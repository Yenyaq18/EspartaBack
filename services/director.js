import { pool, q, one, col, asegurarTablasSistema } from "../config/db.js";
import { ApiError } from "../middleware/auth.js";
import { hashClave } from "./auth.js";
import { generarClave, validarClave } from "./seguridad.js";
import { str, idDe, estadoBimestre, profesoresLista } from "./utils.js";

const cap = (s) => s.toLowerCase().replace(/(^|\s)\S/g, (l) => l.toUpperCase());
const ddmm = (iso) => String(iso).slice(0, 10).split("-").reverse().join("/");

export async function dirBimestres() {
  const rows = await q("SELECT id, nombre, habilitado, fecha_inicio, fecha_fin FROM bimestres ORDER BY id");
  return {
    bimestres: rows.map((b) => ({
      id: b.id, nombre: cap(b.nombre), habilitado: Boolean(b.habilitado), estado: estadoBimestre(b),
      inicio: ddmm(b.fecha_inicio), fin: ddmm(b.fecha_fin),
    })),
  };
}

export async function setBimestre(p) {
  const nombre = str(p.nombre).toUpperCase();
  await idDe("bimestres", nombre, "Bimestre no existe.");
  const h = ["1", "true"].includes(str(p.habilitado)) ? 1 : 0;
  await q("UPDATE bimestres SET habilitado=? WHERE nombre=?", [h, nombre]);
  return { mensaje: h ? "Bimestre habilitado." : "Bimestre deshabilitado." };
}

export async function dirAulas() {
  const aulas = {};
  const inactivos = [];
  for (const s of await col("SELECT nombre FROM salones ORDER BY nombre")) aulas[s] = [];
  for (const x of await q(
    `SELECT a.id, a.nombre, a.usuario, a.tutor, a.activo, s.nombre salon,
            GROUP_CONCAT(DISTINCT c.nombre ORDER BY c.nombre SEPARATOR ', ') cursos
       FROM alumnos a
       JOIN salones s ON s.id=a.salon_id
       LEFT JOIN matriculas m ON m.alumno_id=a.id
       LEFT JOIN cursos c ON c.id=m.curso_id
      GROUP BY a.id, a.nombre, a.usuario, a.tutor, a.activo, s.nombre
      ORDER BY s.nombre, a.nombre`
  )) {
    const item = {
      id: x.id,
      nombre: x.nombre,
      usuario: x.usuario,
      tutor: x.tutor || "",
      codigo: "AL-" + String(x.id).padStart(3, "0"),
      aula: x.salon,
      activo: Boolean(x.activo),
      cursos: x.cursos ? x.cursos.split(", ").filter(Boolean) : [],
    };
    if (x.activo) aulas[x.salon].push(item);
    else inactivos.push(item);
  }
  return { aulas, inactivos };
}

export async function dirProfesores() {
  return { profesores: await profesoresLista() };
}

export async function dirCursos() {
  const cursos = await q(
    `SELECT c.id, c.nombre, c.area, c.horas, MIN(pc.profesor_id) profesor_id
       FROM cursos c
       LEFT JOIN profesor_curso pc ON pc.curso_id = c.id
      GROUP BY c.id, c.nombre, c.area, c.horas
      ORDER BY c.nombre`
  );
  return {
    cursos: cursos.map((c) => ({
      id: c.id,
      nombre: c.nombre,
      area: c.area,
      horas: c.horas,
      profesor_id: c.profesor_id || null,
    })),
  };
}

export async function dirGuardarCurso(p) {
  const cid = Number(p.curso_id);
  if (!(await one("SELECT 1 x FROM cursos WHERE id=?", [cid]))) throw new ApiError("Curso no existe.");
  const horas = Math.max(1, Math.min(20, Number(p.horas) || 3));
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("UPDATE cursos SET horas=? WHERE id=?", [horas, cid]);
    if (str(p.area) !== "") await conn.query("UPDATE cursos SET area=? WHERE id=?", [str(p.area), cid]);
    await conn.query("DELETE FROM profesor_curso WHERE curso_id=?", [cid]);
    if (Number(p.profesor_id) > 0) await conn.query("INSERT INTO profesor_curso(profesor_id,curso_id) VALUES(?,?)", [Number(p.profesor_id), cid]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return { mensaje: "Curso actualizado." };
}

export async function dirProfCurso(p) {
  const pid = Number(p.profesor_id);
  if (!(await one("SELECT 1 x FROM profesores WHERE id=?", [pid]))) throw new ApiError("Profesor no existe.");
  if (!["add", "remove"].includes(p.accion)) throw new ApiError("Acción de curso inválida.", 400);
  const nombre = str(p.curso);
  if (p.accion === "add") {
    if (!nombre) throw new ApiError("Escribe el nombre del curso.");
    await q("INSERT IGNORE INTO cursos(nombre) VALUES(?)", [nombre]);
    const cid = await idDe("cursos", nombre, "Curso no existe.");
    await q("INSERT IGNORE INTO profesor_curso(profesor_id,curso_id) VALUES(?,?)", [pid, cid]);
  } else {
    const cid = await idDe("cursos", nombre, "Curso no existe.");
    await q("DELETE FROM profesor_curso WHERE profesor_id=? AND curso_id=?", [pid, cid]);
  }
  return { mensaje: "Cursos del profesor actualizados.", profesores: await profesoresLista() };
}

// Crea un profesor nuevo (usuario = correo). Clave inicial aleatoria segura
export async function dirAgregarProfesor(p) {
  const nombre = str(p.nombre), email = str(p.email).toLowerCase();
  if (!nombre || !email) throw new ApiError("Completa el nombre y el correo.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError("El correo electrónico no es válido.");
  if (await one("SELECT 1 x FROM profesores WHERE usuario=? OR email=?", [email, email])) throw new ApiError("Ya existe un profesor con ese correo.");
  const lista = (v) => {
    if (Array.isArray(v)) return v;
    try { const j = JSON.parse(v); return Array.isArray(j) ? j : [String(j)]; } catch { return str(v) ? str(v).split(",").map(str) : []; }
  };
  const cursos = lista(p.cursos), aulas = lista(p.aula ?? p.salones);
  const clave = str(p.clave) ? validarClave(str(p.clave)) : generarClave();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [ins] = await conn.query("INSERT INTO profesores(usuario,clave_hash,nombre_completo,email) VALUES(?,?,?,?)", [email, hashClave(clave), nombre, email]);
    for (const c of cursos) {
      const cu = await one("SELECT id FROM cursos WHERE nombre=?", [c], conn);
      if (cu) await conn.query("INSERT IGNORE INTO profesor_curso(profesor_id,curso_id) VALUES(?,?)", [ins.insertId, cu.id]);
    }
    for (const a of aulas) {
      const s = await one("SELECT id FROM salones WHERE nombre=?", [a], conn);
      if (s) await conn.query("INSERT IGNORE INTO profesor_salon(profesor_id,salon_id) VALUES(?,?)", [ins.insertId, s.id]);
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return { mensaje: `Profesor creado. Usuario: ${email} · Clave inicial: ${clave} (anótala: no se vuelve a mostrar)`, profesores: await profesoresLista() };
}

export async function dirEditarProfesor(p) {
  await asegurarTablasSistema();
  const pid = Number(p.profesor_id || p.id);
  const actual = await one("SELECT id, usuario, nombre_completo, email FROM profesores WHERE id=?", [pid]);
  if (!actual) throw new ApiError("Profesor no existe.", 404);

  const nombre = str(p.nombre) || actual.nombre_completo || actual.usuario;
  const emailRaw = str(p.email).toLowerCase();
  const email = emailRaw || actual.email || "";
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError("El correo electrónico no es válido.");
  }
  const nuevoUsuario = email || actual.usuario;
  if (nuevoUsuario !== actual.usuario) {
    const dup = await one("SELECT 1 x FROM profesores WHERE (usuario=? OR email=?) AND id<>?", [
      nuevoUsuario,
      nuevoUsuario,
      pid,
    ]);
    if (dup) throw new ApiError("Ya existe otro profesor con ese correo.");
  }

  const lista = (v) => {
    if (v === undefined || v === null) return null;
    if (Array.isArray(v)) return v;
    try {
      const j = JSON.parse(v);
      return Array.isArray(j) ? j : [String(j)];
    } catch {
      return str(v) ? str(v).split(",").map(str).filter(Boolean) : [];
    }
  };
  const aulas = lista(p.aula ?? p.salones);
  const cursos = lista(p.cursos);

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("UPDATE profesores SET usuario=?, nombre_completo=?, email=? WHERE id=?", [
      nuevoUsuario,
      nombre,
      email || null,
      pid,
    ]);
    if (aulas !== null) {
      await conn.query("DELETE FROM profesor_salon WHERE profesor_id=?", [pid]);
      for (const a of aulas) {
        const s = await one("SELECT id FROM salones WHERE nombre=?", [a], conn);
        if (s) await conn.query("INSERT IGNORE INTO profesor_salon(profesor_id,salon_id) VALUES(?,?)", [pid, s.id]);
      }
    }
    if (cursos !== null) {
      await conn.query("DELETE FROM profesor_curso WHERE profesor_id=?", [pid]);
      for (const c of cursos) {
        const cu = await one("SELECT id FROM cursos WHERE nombre=?", [c], conn);
        if (cu) await conn.query("INSERT IGNORE INTO profesor_curso(profesor_id,curso_id) VALUES(?,?)", [pid, cu.id]);
      }
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return { mensaje: "Profesor actualizado correctamente.", profesores: await profesoresLista() };
}

export async function dirEliminarProfesor(p) {
  await asegurarTablasSistema();
  const pid = Number(p.profesor_id || p.id);
  const prof = await one("SELECT id, nombre_completo, usuario FROM profesores WHERE id=?", [pid]);
  if (!prof) throw new ApiError("Profesor no existe.", 404);
  await q("UPDATE profesores SET activo = 0 WHERE id = ?", [pid]);
  return {
    mensaje: `Profesor "${prof.nombre_completo || prof.usuario}" desactivado (puedes restaurarlo cuando quieras).`,
    profesores: await profesoresLista(),
  };
}

export async function dirRestaurarProfesor(p) {
  await asegurarTablasSistema();
  const pid = Number(p.profesor_id || p.id);
  const prof = await one("SELECT id, nombre_completo, usuario FROM profesores WHERE id=?", [pid]);
  if (!prof) throw new ApiError("Profesor no existe.", 404);
  await q("UPDATE profesores SET activo = 1 WHERE id = ?", [pid]);
  return {
    mensaje: `Profesor "${prof.nombre_completo || prof.usuario}" restaurado correctamente.`,
    profesores: await profesoresLista(),
  };
}

export async function dirResumen() {
  await asegurarTablasSistema();
  const act = await one("SELECT id FROM bimestres WHERE habilitado=1 ORDER BY id DESC LIMIT 1");
  const promPromise = act
    ? one("SELECT AVG(n.nota) p FROM notas n JOIN evaluaciones e ON e.id=n.evaluacion_id WHERE e.bimestre_id=? AND n.sin_nota=0", [act.id])
    : Promise.resolve({ p: null });
  const countsPromise = one(
    `SELECT
       (SELECT COUNT(*) FROM alumnos WHERE activo=1) alumnos,
       (SELECT COUNT(*) FROM salones) aulas,
       (SELECT COUNT(*) FROM profesores WHERE activo=1) profesores,
       (SELECT COUNT(*) FROM cursos) cursos`
  );
  const [promRow, counts] = await Promise.all([promPromise, countsPromise]);
  const prom = promRow?.p ?? null;
  return {
    alumnos: Number(counts?.alumnos || 0),
    aulas: Number(counts?.aulas || 0),
    profesores: Number(counts?.profesores || 0),
    cursos: Number(counts?.cursos || 0),
    promedio_general: prom === null ? null : Math.round(Number(prom) * 10) / 10,
  };
}

export async function dirPromedios() {
  const bimestres = {};
  for (const r of await q("SELECT b.nombre, AVG(n.nota) p FROM bimestres b LEFT JOIN evaluaciones e ON e.bimestre_id=b.id LEFT JOIN notas n ON n.evaluacion_id=e.id AND n.sin_nota=0 GROUP BY b.id,b.nombre ORDER BY b.id"))
    bimestres[r.nombre] = r.p === null ? null : Math.round(Number(r.p) * 10) / 10;
  const detalle = (
    await q(`SELECT b.nombre bim, c.nombre curso, s.nombre aula, AVG(n.nota) p FROM notas n JOIN evaluaciones e ON e.id=n.evaluacion_id
              JOIN bimestres b ON b.id=e.bimestre_id JOIN cursos c ON c.id=e.curso_id JOIN salones s ON s.id=e.salon_id
             WHERE n.sin_nota=0 GROUP BY b.id,c.id,s.id`)
  ).map((r) => ({ bimestre: r.bim, curso: r.curso, aula: r.aula, promedio: Math.round(Number(r.p) * 10) / 10 }));
  return { bimestres, detalle };
}
