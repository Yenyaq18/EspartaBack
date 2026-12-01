import { alumnoPorNombre, notasDeAlumno, asistenciaDeAlumno } from "./utils.js";
import { one } from "../config/db.js";

// El estudiante solo ve SUS datos (sale del token). Profesor/director pueden consultar por nombre y salón.
async function alumnoId(p, user) {
  if (user.role === "estudiante") return user.id;
  return alumnoPorNombre(p.nombre, p.salon);
}

export async function getNotas(p, user) {
  return { bimestres: await notasDeAlumno(await alumnoId(p, user)) };
}
export async function getAsist(p, user) {
  return asistenciaDeAlumno(await alumnoId(p, user));
}
export async function getTodo(p, user) {
  const id = await alumnoId(p, user);
  return { notas: await notasDeAlumno(id), asistencia: await asistenciaDeAlumno(id) };
}
export { one };
