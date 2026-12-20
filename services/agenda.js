import { asegurarTablasSistema, one, q } from "../config/db.js";
import { ApiError } from "../middleware/auth.js";
import { str } from "./utils.js";

function normalizarFechaIso(valor) {
  const txt = str(valor);
  if (/^\d{4}-\d{2}-\d{2}$/.test(txt)) return txt;
  return new Date().toISOString().slice(0, 10);
}

function mapTarea(r) {
  return {
    id: r.id,
    texto: r.texto,
    fecha: String(r.fecha).slice(0, 10),
    prioridad: r.prioridad === "alta" ? "alta" : "normal",
    completada: Boolean(r.completada),
  };
}

export async function listarTareas(_p, user) {
  await asegurarTablasSistema();
  const rows = await q(
    `SELECT id, texto, fecha, prioridad, completada
       FROM agenda_tareas
      WHERE usuario_rol = ? AND usuario_id = ?
      ORDER BY completada ASC, fecha ASC, id DESC`,
    [user.role, user.id]
  );
  return { tareas: rows.map(mapTarea) };
}

export async function crearTarea(p, user) {
  await asegurarTablasSistema();
  const texto = str(p.texto).slice(0, 300);
  if (!texto) throw new ApiError("Escribe el contenido de la tarea.", 400);
  const fecha = normalizarFechaIso(p.fecha);
  const prioridad = str(p.prioridad).toLowerCase() === "alta" ? "alta" : "normal";

  const ins = await q(
    `INSERT INTO agenda_tareas(usuario_rol, usuario_id, texto, fecha, prioridad, completada)
     VALUES (?, ?, ?, ?, ?, 0)`,
    [user.role, user.id, texto, fecha, prioridad]
  );
  const row = await one("SELECT id, texto, fecha, prioridad, completada FROM agenda_tareas WHERE id = ?", [ins.insertId]);
  return { mensaje: "Tarea guardada en tu agenda.", tarea: mapTarea(row) };
}

export async function alternarTarea(p, user) {
  await asegurarTablasSistema();
  const id = Number(p.id);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError("Tarea inválida.", 400);
  const row = await one(
    "SELECT id, completada FROM agenda_tareas WHERE id = ? AND usuario_rol = ? AND usuario_id = ?",
    [id, user.role, user.id]
  );
  if (!row) throw new ApiError("Tarea no encontrada.", 404);
  const nuevoEstado =
    p.completada !== undefined && p.completada !== ""
      ? ["1", "true"].includes(str(p.completada).toLowerCase())
        ? 1
        : 0
      : row.completada
        ? 0
        : 1;
  await q("UPDATE agenda_tareas SET completada = ? WHERE id = ? AND usuario_rol = ? AND usuario_id = ?", [
    nuevoEstado,
    id,
    user.role,
    user.id,
  ]);
  const actualizada = await one("SELECT id, texto, fecha, prioridad, completada FROM agenda_tareas WHERE id = ?", [id]);
  return { tarea: mapTarea(actualizada) };
}

export async function eliminarTarea(p, user) {
  await asegurarTablasSistema();
  const id = Number(p.id);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError("Tarea inválida.", 400);
  const row = await one("SELECT id FROM agenda_tareas WHERE id = ? AND usuario_rol = ? AND usuario_id = ?", [
    id,
    user.role,
    user.id,
  ]);
  if (!row) throw new ApiError("Tarea no encontrada.", 404);
  await q("DELETE FROM agenda_tareas WHERE id = ? AND usuario_rol = ? AND usuario_id = ?", [id, user.role, user.id]);
  return { mensaje: "Tarea eliminada." };
}
