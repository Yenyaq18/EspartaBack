import { pool, q, one, col } from "../config/db.js";
import { ApiError } from "../middleware/auth.js";
import { hashClave, cursosYSalonesDe } from "./auth.js";
import { generarClave } from "./seguridad.js";
import {
  str, mayus, fmtNota, parseNota, parseFecha, idDe, exigirBimestreAbierto, alumnoPorNombre, slug, notasDeAlumno,
} from "./utils.js";

// ---- permisos: un profesor solo trabaja en SUS cursos y salones; el director en todos ----
export async function exigirSalon(user, salonId) {
  if (user.role === "director") return;
  const s = await one("SELECT 1 x FROM profesor_salon WHERE profesor_id=? AND salon_id=?", [user.id, salonId]);
  if (!s) throw new ApiError("No tienes permiso para este salón.", 403);
}

export async function exigirCursoYSalon(user, cursoId, salonId) {
  if (user.role === "director") return;
  const c = await one("SELECT 1 x FROM profesor_curso WHERE profesor_id=? AND curso_id=?", [user.id, cursoId]);
  const s = await one("SELECT 1 x FROM profesor_salon WHERE profesor_id=? AND salon_id=?", [user.id, salonId]);
  if (!c || !s) throw new ApiError("No tienes permiso para este curso o salón.", 403);
}

export async function getConfig(p, user) {
  const bimestres = (
    await q("SELECT nombre, habilitado, DATE_FORMAT(fecha_inicio,'%d/%m/%Y') inicio, DATE_FORMAT(fecha_fin,'%d/%m/%Y') fin FROM bimestres ORDER BY id")
  ).map((b) => ({ ...b, habilitado: Boolean(b.habilitado) }));
  if (user.role === "admin") return { bimestres, ...(await cursosYSalonesDe(user.id)) };
  return {
    bimestres,
    cursos: await col("SELECT nombre FROM cursos ORDER BY nombre"),
    salones: await col("SELECT nombre FROM salones ORDER BY nombre"),
  };
}

export async function getAlumnos(p, user) {
  const salon = str(p.salon), curso = str(p.curso);
  const salId = await idDe("salones", salon, "Salón no existe.");
  if (user.role === "admin") {
    if (curso === "") await exigirSalon(user, salId);
    else await exigirCursoYSalon(user, await idDe("cursos", curso, "Curso no existe."), salId);
  }
  const alumnos = curso === ""
    ? await col("SELECT a.nombre FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE s.nombre=? AND a.activo=1 ORDER BY a.nombre", [salon])
    : await col(
        `SELECT a.nombre FROM alumnos a JOIN salones s ON s.id=a.salon_id JOIN matriculas m ON m.alumno_id=a.id
          JOIN cursos c ON c.id=m.curso_id WHERE s.nombre=? AND c.nombre=? AND a.activo=1 ORDER BY a.nombre`,
        [salon, curso]
      );
  return { alumnos };
}

export async function getAlumnosPorSalon(user) {
  const salones = {};
  const nombresSalones = user?.role === "admin"
    ? await col("SELECT s.nombre FROM profesor_salon ps JOIN salones s ON s.id=ps.salon_id WHERE ps.profesor_id=? ORDER BY s.nombre", [user.id])
    : await col("SELECT nombre FROM salones ORDER BY nombre");
  for (const s of nombresSalones) salones[s] = [];
  if (!nombresSalones.length) return { salones };
  for (const x of await q(
    "SELECT a.nombre, s.nombre salon FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.activo=1 AND s.nombre IN (?) ORDER BY a.nombre",
    [nombresSalones]
  )) salones[x.salon].push(x.nombre);
  return { salones };
}

export async function datosNotasBim(bimestre, salon, curso) {
  const bimId = await idDe("bimestres", str(bimestre), "Bimestre no existe.");
  const salId = await idDe("salones", str(salon), "Salón no existe.");
  const curId = await idDe("cursos", str(curso), "Curso no existe.");
  const ev = await q(
    "SELECT id, tipo, DATE_FORMAT(fecha,'%d/%m') f FROM evaluaciones WHERE bimestre_id=? AND salon_id=? AND curso_id=? ORDER BY orden, id",
    [bimId, salId, curId]
  );
  const columnas = ev.map((e) => `${e.tipo} ${e.f}`);
  const col_indices = ev.map((e) => e.id);
  const pos = new Map(ev.map((e, i) => [e.id, i]));
  const notas = {};
  for (const n of await col("SELECT a.nombre FROM alumnos a JOIN matriculas m ON m.alumno_id=a.id WHERE a.salon_id=? AND m.curso_id=? AND a.activo=1 ORDER BY a.nombre", [salId, curId]))
    notas[n] = ev.map(() => "");
  if (ev.length) {
    for (const r of await q(
      "SELECT a.nombre, n.evaluacion_id, n.nota, n.sin_nota FROM notas n JOIN alumnos a ON a.id=n.alumno_id WHERE n.evaluacion_id IN (?)",
      [col_indices]
    ))
      if (notas[r.nombre]) notas[r.nombre][pos.get(r.evaluacion_id)] = fmtNota(r.nota, r.sin_nota);
  }
  return { columnas, col_indices, notas };
}

export async function getNotasBim(p, user) {
  if (user.role === "admin") await exigirCursoYSalon(user, await idDe("cursos", str(p.curso), "Curso no existe."), await idDe("salones", str(p.salon), "Salón no existe."));
  return datosNotasBim(p.bimestre, p.salon, p.curso);
}

export async function getInforme(p, user) {
  if (user?.role === "admin") {
    await exigirSalon(user, await idDe("salones", str(p.salon), "Salón no existe."));
  }
  const alId = await alumnoPorNombre(p.alumno, p.salon);
  const rows = await q(
    `SELECT c.nombre curso, AVG(n.nota) prom FROM matriculas m JOIN cursos c ON c.id=m.curso_id
       LEFT JOIN evaluaciones e ON e.curso_id=c.id AND e.salon_id=(SELECT salon_id FROM alumnos WHERE id=?)
            AND e.bimestre_id=(SELECT id FROM bimestres WHERE nombre=?)
       LEFT JOIN notas n ON n.evaluacion_id=e.id AND n.alumno_id=m.alumno_id AND n.sin_nota=0
      WHERE m.alumno_id=? GROUP BY c.id, c.nombre ORDER BY c.nombre`,
    [alId, str(p.bimestre), alId]
  );
  const detalles = (await notasDeAlumno(alId)).find((b) => b.nombre === str(p.bimestre).toUpperCase())?.cursos || [];
  const cursos = rows.map((r) => {
    const detalle = detalles.find((c) => c.curso === r.curso);
    return {
      curso: r.curso,
      promedio: r.prom === null ? null : Number(r.prom).toFixed(1),
      notas: detalle?.notas || { PC: [], TAREA: [], ACTITUD: [], EXAMEN: [] },
      promedios: detalle?.promedios || {},
    };
  });
  const vals = cursos.filter((c) => c.promedio !== null).map((c) => Number(c.promedio));
  return { cursos, promedio_general: vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : null };
}

const TIPOS = ["PC", "EP", "EF", "ACTITUD", "TAREA", "EXAMEN"];

export async function guardarNotas(p, user) {
  await exigirBimestreAbierto(str(p.bimestre));
  const bimId = await idDe("bimestres", str(p.bimestre), "Bimestre no existe.");
  const salId = await idDe("salones", str(p.salon), "Salón no existe.");
  const curId = await idDe("cursos", str(p.curso), "Curso no existe.");
  await exigirCursoYSalon(user, curId, salId);
  const tipo = mayus(str(p.tipo));
  if (!TIPOS.includes(tipo)) throw new ApiError("Tipo de evaluación inválido.");
  const fecha = parseFecha(p.fecha);
  let datos;
  try { datos = typeof p.datos === "string" ? JSON.parse(p.datos) : p.datos; } catch { datos = null; }
  if (!Array.isArray(datos)) throw new ApiError("Datos de notas inválidos.");

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const { o } = await one("SELECT COALESCE(MAX(orden),0)+1 o FROM evaluaciones WHERE bimestre_id=? AND salon_id=? AND curso_id=?", [bimId, salId, curId], conn);
    const [ins] = await conn.query("INSERT INTO evaluaciones(bimestre_id,salon_id,curso_id,tipo,fecha,orden) VALUES(?,?,?,?,?,?)", [bimId, salId, curId, tipo, fecha, o]);
    let n = 0;
    for (const d of datos) {
      const al = await one("SELECT id FROM alumnos WHERE nombre=? AND salon_id=?", [str(d.alumno), salId], conn);
      if (!al) continue;
      const [nota, sn] = parseNota(d.nota);
      if (nota === null && !sn) continue; // vacío: no se guarda
      await conn.query("INSERT INTO notas(evaluacion_id,alumno_id,nota,sin_nota) VALUES(?,?,?,?)", [ins.insertId, al.id, nota, sn]);
      n++;
    }
    await conn.commit();
    return { mensaje: `Evaluación ${tipo} guardada (${n} notas).` };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

export async function editarNota(p, user) {
  await exigirBimestreAbierto(str(p.bimestre));
  const salId = await idDe("salones", str(p.salon), "Salón no existe.");
  const alId = await alumnoPorNombre(p.alumno, p.salon);
  const ev = await one(
    `SELECT e.id, e.curso_id FROM evaluaciones e JOIN bimestres b ON b.id=e.bimestre_id JOIN cursos c ON c.id=e.curso_id
      WHERE e.id=? AND b.nombre=? AND e.salon_id=? AND c.nombre=?`,
    [Number(p.col_idx), str(p.bimestre), salId, str(p.curso)]
  );
  if (!ev) throw new ApiError("Evaluación no encontrada.");
  await exigirCursoYSalon(user, ev.curso_id, salId);
  const [nota, sn] = parseNota(p.nueva_nota);
  if (nota === null && !sn) await q("DELETE FROM notas WHERE evaluacion_id=? AND alumno_id=?", [ev.id, alId]);
  else
    await q(
      "INSERT INTO notas(evaluacion_id,alumno_id,nota,sin_nota) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE nota=VALUES(nota), sin_nota=VALUES(sin_nota)",
      [ev.id, alId, nota, sn]
    );
  return { mensaje: "Nota actualizada." };
}

export async function agregarAlumno(p, user) {
  const nombre = mayus(str(p.alumno)).replace(/\s+/g, " ");
  if (!nombre || !str(p.salon)) throw new ApiError("Nombre y salón son obligatorios.");
  const salId = await idDe("salones", mayus(str(p.salon)), "El salón no existe.");
  if (user?.role === "admin") await exigirSalon(user, salId);
  if (await one("SELECT 1 x FROM alumnos WHERE nombre=?", [nombre])) throw new ApiError("Ese alumno ya existe.");
  const w = nombre.split(" ").map(slug);
  const base = `${w[0]}.${w[2] ?? w[1] ?? "x"}`;
  let u = base, k = 2;
  while (await one("SELECT 1 x FROM alumnos WHERE usuario=?", [u])) u = base + k++;
  const claveInicial = generarClave();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [ins] = await conn.query("INSERT INTO alumnos(nombre,usuario,clave_hash,salon_id,tutor) VALUES(?,?,?,?,?)", [nombre, u, hashClave(claveInicial), salId, mayus(str(p.tutor))]);
    await conn.query(
      "INSERT IGNORE INTO matriculas(alumno_id,curso_id) SELECT DISTINCT ?, m.curso_id FROM matriculas m JOIN alumnos a ON a.id=m.alumno_id WHERE a.salon_id=?",
      [ins.insertId, salId]
    );
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return {
    mensaje: `Alumno agregado. Usuario: ${u} · Clave inicial: ${claveInicial} (anótala: no se vuelve a mostrar)`,
    usuario: u,
    clave_inicial: claveInicial,
  };
}

async function resolverAlumnoConPermiso(p, user) {
  let row;
  if (p.id && Number(p.id) > 0) {
    row = await one(
      "SELECT a.id, a.nombre, a.usuario, a.salon_id, s.nombre salon, a.tutor, a.activo FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.id=?",
      [Number(p.id)]
    );
  } else {
    const nombre = str(p.alumno);
    const salon = str(p.salon);
    row = salon
      ? await one(
          "SELECT a.id, a.nombre, a.usuario, a.salon_id, s.nombre salon, a.tutor, a.activo FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.nombre=? AND s.nombre=?",
          [nombre, salon]
        )
      : await one(
          "SELECT a.id, a.nombre, a.usuario, a.salon_id, s.nombre salon, a.tutor, a.activo FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.nombre=?",
          [nombre]
        );
  }
  if (!row) throw new ApiError("Alumno no encontrado.", 404);
  if (user?.role === "admin") await exigirSalon(user, row.salon_id);
  return row;
}

export async function detalleAlumno(p, user) {
  const al = await resolverAlumnoConPermiso(p, user);
  const cursos = await col(
    "SELECT c.nombre FROM matriculas m JOIN cursos c ON c.id=m.curso_id WHERE m.alumno_id=? ORDER BY c.nombre",
    [al.id]
  );
  return {
    alumno: {
      id: al.id,
      codigo: "AL-" + String(al.id).padStart(3, "0"),
      nombre: al.nombre,
      usuario: al.usuario,
      salon: al.salon,
      tutor: al.tutor || "",
      activo: Boolean(al.activo),
      cursos,
    },
  };
}

export async function getAlumnosInactivos(user) {
  const args = [];
  let where = "a.activo = 0";
  if (user?.role === "admin") {
    where += " AND a.salon_id IN (SELECT salon_id FROM profesor_salon WHERE profesor_id=?)";
    args.push(user.id);
  }
  const alumnos = await q(
    `SELECT a.id, a.nombre, a.usuario, s.nombre salon, a.tutor
       FROM alumnos a JOIN salones s ON s.id=a.salon_id
      WHERE ${where} ORDER BY s.nombre, a.nombre`,
    args
  );
  return { alumnos };
}

export async function editarAlumno(p, user) {
  const al = await resolverAlumnoConPermiso(p, user);
  const nuevoNombre = mayus(str(p.nuevo_nombre || p.nombre || al.nombre)).replace(/\s+/g, " ");
  const nuevoSalonNombre = mayus(str(p.nuevo_salon || p.salon || al.salon));
  const nuevoTutor = p.tutor !== undefined ? mayus(str(p.tutor)) : al.tutor;
  if (!nuevoNombre || !nuevoSalonNombre) throw new ApiError("Nombre y salón son obligatorios.");

  const nuevoSalId = await idDe("salones", nuevoSalonNombre, "El salón no existe.");
  if (user?.role === "admin" && nuevoSalId !== al.salon_id) {
    await exigirSalon(user, nuevoSalId);
  }
  const dup = await one("SELECT id FROM alumnos WHERE nombre=? AND id<>?", [nuevoNombre, al.id]);
  if (dup) throw new ApiError("Ya existe otro alumno con ese nombre.");

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("UPDATE alumnos SET nombre=?, salon_id=?, tutor=? WHERE id=?", [
      nuevoNombre,
      nuevoSalId,
      nuevoTutor || null,
      al.id,
    ]);
    if (nuevoSalId !== al.salon_id) {
      await conn.query(
        "INSERT IGNORE INTO matriculas(alumno_id,curso_id) SELECT DISTINCT ?, m.curso_id FROM matriculas m JOIN alumnos a ON a.id=m.alumno_id WHERE a.salon_id=?",
        [al.id, nuevoSalId]
      );
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return { mensaje: `Alumno "${nuevoNombre}" actualizado correctamente.` };
}

export async function eliminarAlumno(p, user) {
  const al = await resolverAlumnoConPermiso(p, user);
  await q("UPDATE alumnos SET activo = 0 WHERE id = ?", [al.id]);
  return { mensaje: `Alumno "${al.nombre}" desactivado (puedes restaurarlo cuando quieras).` };
}

export async function restaurarAlumno(p, user) {
  const al = await resolverAlumnoConPermiso(p, user);
  await q("UPDATE alumnos SET activo = 1 WHERE id = ?", [al.id]);
  return { mensaje: `Alumno "${al.nombre}" restaurado correctamente.` };
}

// ---------- ASISTENCIA ----------
export async function getAsistenciaDia(p, user) {
  const fecha = parseFecha(p.fecha);
  const salon = str(p.salon);
  const args = [fecha];
  let w = "a.activo=1";
  if (salon !== "" && mayus(salon) !== "TODOS") {
    if (user?.role === "admin") await exigirSalon(user, await idDe("salones", salon, "Salón no existe."));
    w += " AND s.nombre=?";
    args.push(salon);
  } else if (user?.role === "admin") {
    w += " AND s.id IN (SELECT salon_id FROM profesor_salon WHERE profesor_id=?)";
    args.push(user.id);
  }
  const alumnos = await q(
    `SELECT a.nombre, s.nombre salon, COALESCE(x.estado,'') estado FROM alumnos a JOIN salones s ON s.id=a.salon_id
       LEFT JOIN asistencia x ON x.alumno_id=a.id AND x.fecha=? WHERE ${w} ORDER BY s.nombre, a.nombre`,
    args
  );
  return { alumnos };
}

export async function guardarAsistencia(p, user) {
  const fecha = parseFecha(p.fecha);
  let datos;
  try { datos = typeof p.datos === "string" ? JSON.parse(p.datos) : p.datos; } catch { datos = null; }
  if (!Array.isArray(datos)) throw new ApiError("Datos inválidos.");
  if (user?.role === "admin") {
    const salonesUnicos = [...new Set(datos.map((d) => str(d?.salon)).filter(Boolean))];
    for (const sal of salonesUnicos) {
      await exigirSalon(user, await idDe("salones", sal, "Salón no existe."));
    }
  }
  const conn = await pool.getConnection();
  let n = 0;
  try {
    await conn.beginTransaction();
    for (const d of datos) {
      const id = await alumnoPorNombre(d.alumno, d.salon);
      const e = mayus(str(d.estado));
      if (e === "") await conn.query("DELETE FROM asistencia WHERE alumno_id=? AND fecha=?", [id, fecha]);
      else if (["P", "A", "T"].includes(e)) {
        await conn.query("INSERT INTO asistencia(alumno_id,fecha,estado) VALUES(?,?,?) ON DUPLICATE KEY UPDATE estado=VALUES(estado)", [id, fecha, e]);
        n++;
      }
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return { mensaje: `Asistencia guardada (${n} registros).` };
}
