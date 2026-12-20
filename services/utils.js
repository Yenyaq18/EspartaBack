import { ApiError } from "../middleware/auth.js";
import { asegurarTablasSistema, q, one, col } from "../config/db.js";

export const mayus = (s) => String(s ?? "").toUpperCase();
export const str = (v) => String(v ?? "").trim();

export function fmtNota(n, sn) {
  if (sn) return "S.N.";
  if (n === null || n === undefined) return "";
  return String(Number(n));
}

// "18", "18,5", "S.N." o "" -> [nota|null, sin_nota]
export function parseNota(v) {
  const s = str(v);
  if (s === "") return [null, 0];
  if (["S.N.", "SN"].includes(s.toUpperCase())) return [null, 1];
  const n = Number(s.replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 20) throw new ApiError("La nota debe ser un número entre 0 y 20 (o S.N.).");
  return [Math.round(n * 10) / 10, 0];
}

// "20/10/2026" -> "2026-10-20"
export function parseFecha(texto) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str(texto));
  if (!m) throw new ApiError("Fecha inválida (usa dd/mm/aaaa).");
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const f = new Date(Date.UTC(y, mo - 1, d));
  if (f.getUTCFullYear() !== y || f.getUTCMonth() !== mo - 1 || f.getUTCDate() !== d) throw new ApiError("Fecha inválida (usa dd/mm/aaaa).");
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
export const ddmmyyyy = (iso) => String(iso).slice(0, 10).split("-").reverse().join("/");

export function promedio(valores) {
  return valores.length ? Math.round((valores.reduce((a, b) => a + b, 0) / valores.length) * 10) / 10 : null;
}

export function slug(s) {
  return String(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

const TABLAS_CATALOGO = new Set(["bimestres", "salones", "cursos"]);

export async function idDe(tabla, nombre, msg) {
  if (!TABLAS_CATALOGO.has(tabla)) throw new ApiError("Tabla no permitida.", 400);
  const r = await one(`SELECT id FROM ${tabla} WHERE nombre = ?`, [nombre]);
  if (!r) throw new ApiError(msg);
  return r.id;
}

export async function exigirBimestreAbierto(nombre) {
  const b = await one("SELECT habilitado FROM bimestres WHERE nombre = ?", [nombre]);
  if (!b) throw new ApiError("Bimestre no existe.");
  if (!b.habilitado) throw new ApiError("El bimestre no está habilitado para registrar notas.");
}

export async function alumnoPorNombre(nombre, salon) {
  const a = await one(
    "SELECT a.id FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.nombre = ? AND s.nombre = ?",
    [str(nombre), str(salon)]
  );
  if (!a) throw new ApiError("Alumno no encontrado.");
  return a.id;
}

// ---------- Notas de un alumno en el formato que usa el frontend del estudiante ----------
export async function notasDeAlumno(alumnoId) {
  const rows = await q(
    `SELECT b.nombre bimestre, c.nombre curso, e.tipo, DATE_FORMAT(e.fecha,'%d/%m') fecha, n.nota
       FROM notas n JOIN evaluaciones e ON e.id=n.evaluacion_id
       JOIN bimestres b ON b.id=e.bimestre_id JOIN cursos c ON c.id=e.curso_id
      WHERE n.alumno_id = ? AND n.sin_nota = 0 AND n.nota IS NOT NULL ORDER BY e.orden, e.id`,
    [alumnoId]
  );
  const data = {};
  for (const r of rows) {
    data[r.bimestre] ??= {};
    data[r.bimestre][r.curso] ??= {};
    (data[r.bimestre][r.curso][r.tipo] ??= []).push({ fecha: r.fecha, nota: Number(r.nota) });
  }
  const res = [];
  for (const bim of await col("SELECT nombre FROM bimestres ORDER BY id")) {
    const cursos = Object.entries(data[bim] || {}).map(([curso, tipos]) => {
      const notas = { PC: [], TAREA: [], ACTITUD: [], EXAMEN: [] };
      const prom = { PC: null, TAREA: null, ACTITUD: null, EXAMEN: null };
      for (const [t, lista] of Object.entries(tipos)) {
        notas[t] = lista;
        prom[t] = promedio(lista.map((x) => x.nota));
      }
      prom.FINAL = promedio(Object.values(prom).filter((x) => x !== null));
      return { curso, notas, promedios: prom };
    });
    cursos.sort((a, b) => a.curso.localeCompare(b.curso));
    res.push({ nombre: bim, cursos });
  }
  return res;
}

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
export async function asistenciaDeAlumno(alumnoId) {
  const rows = await q("SELECT fecha, estado FROM asistencia WHERE alumno_id = ? ORDER BY fecha", [alumnoId]);
  const c = { P: 0, A: 0, T: 0 };
  const registros = rows.map((r) => {
    const [y, m, d] = r.fecha.slice(0, 10).split("-").map(Number);
    c[r.estado]++;
    return { fecha: ddmmyyyy(r.fecha), dia: DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()], estado: r.estado };
  });
  const total = c.P + c.A + c.T;
  return { registros, resumen: { ...c, total, pct_asist: total ? Math.round((c.P / total) * 100) : 0 } };
}

export function estadoBimestre(b) {
  if (b.habilitado) return "Activo";
  return b.fecha_fin < new Date().toISOString().slice(0, 10) ? "Cerrado" : "Pendiente";
}

export async function profesoresLista(soloActivos = false) {
  await asegurarTablasSistema();
  const where = soloActivos ? "WHERE activo = 1" : "";
  const out = [];
  for (const p of await q(`SELECT id, usuario, nombre_completo, email, activo FROM profesores ${where} ORDER BY activo DESC, usuario`)) {
    const cursos = await col(
      "SELECT c.nombre FROM profesor_curso pc JOIN cursos c ON c.id=pc.curso_id WHERE pc.profesor_id=? ORDER BY c.nombre",
      [p.id]
    );
    const aulas = await col(
      "SELECT s.nombre FROM profesor_salon ps JOIN salones s ON s.id=ps.salon_id WHERE ps.profesor_id=? ORDER BY s.nombre",
      [p.id]
    );
    const nombre =
      p.nombre_completo ||
      p.usuario.replace(/_/g, " ").toLowerCase().replace(/(^|\s)\S/g, (l) => l.toUpperCase());
    const activo = p.activo === undefined ? true : Boolean(p.activo);
    out.push({
      id: p.id,
      usuario: p.usuario,
      email: p.email || "",
      nombre,
      iniciales: nombre.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join(""),
      curso: cursos[0] || "Sin asignar",
      cursos,
      salones: aulas,
      aula: aulas.join(", "),
      activo,
      estado: activo ? "Activo" : "Inactivo",
    });
  }
  return out;
}
