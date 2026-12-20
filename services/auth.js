import bcrypt from "bcryptjs";
import { q, one, col } from "../config/db.js";
import { firmar, ApiError } from "../middleware/auth.js";
import { q as consulta, one as una } from "../config/db.js";
import { str, } from "./utils.js";
import { validarClave } from "./seguridad.js";

// Los hashes de MySQL pueden venir como $2y$ (PHP) o $2b$ (Python): bcryptjs los entiende normalizando el prefijo
const verificar = (clave, hash) => bcrypt.compareSync(String(clave ?? ""), String(hash).replace(/^\$2[yb]\$/, "$2a$"));
export const MAL = "Usuario o contraseña incorrectos.";
export const CLAVE_ACTUAL_MAL = "La contraseña actual no es correcta.";

export async function cursosYSalonesDe(profesorId) {
  return {
    cursos: await col("SELECT c.nombre FROM profesor_curso pc JOIN cursos c ON c.id=pc.curso_id WHERE pc.profesor_id=? ORDER BY c.nombre", [profesorId]),
    salones: await col("SELECT s.nombre FROM profesor_salon ps JOIN salones s ON s.id=ps.salon_id WHERE ps.profesor_id=? ORDER BY s.nombre", [profesorId]),
  };
}

export async function login(p) {
  const u = await one("SELECT * FROM profesores WHERE usuario = ? AND activo = 1", [str(p.profesor)]);
  if (!u || !verificar(p.clave, u.clave_hash)) throw new ApiError(MAL);
  const token = firmar({ role: "admin", id: u.id, usuario: u.usuario }, u.clave_hash);
  return { role: "admin", profesor: u.usuario, token, ...(await cursosYSalonesDe(u.id)) };
}

export async function loginEst(p) {
  const u = await one(
    "SELECT a.*, s.nombre salon FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.usuario = ? AND a.activo = 1",
    [str(p.usuario)]
  );
  if (!u || !verificar(p.clave, u.clave_hash)) throw new ApiError(MAL);
  const token = firmar({ role: "estudiante", id: u.id, usuario: u.usuario }, u.clave_hash);
  return { role: "estudiante", usuario: u.usuario, nombre: u.nombre, salon: u.salon, token };
}

export async function loginDir(p) {
  const u = await one("SELECT * FROM direccion WHERE usuario = ?", [str(p.usuario)]);
  if (!u || !verificar(p.clave, u.clave_hash)) throw new ApiError(MAL);
  const token = firmar({ role: "director", id: u.id, usuario: u.usuario }, u.clave_hash);
  return { role: "director", usuario: u.usuario, nombre: u.nombre, rol: u.rol, token };
}

export const hashClave = (clave) => bcrypt.hashSync(String(clave), 12);

// Un solo punto de entrada: prueba profesor -> director -> alumno con el mismo usuario y clave
export async function loginAuto(p) {
  const usuario = str(p.usuario ?? p.profesor);
  const intentos = [
    () => login({ profesor: usuario, clave: p.clave }),
    () => loginDir({ usuario, clave: p.clave }),
    () => loginEst({ usuario, clave: p.clave }),
  ];
  for (const intento of intentos) {
    try {
      return await intento();
    } catch (e) {
      if (!(e instanceof ApiError) || e.message !== MAL) throw e;
    }
  }
  throw new ApiError(MAL);
}

const TABLA_POR_ROL = { estudiante: "alumnos", admin: "profesores", director: "direccion" };

// Cualquier usuario cambia SU contraseña (necesita la actual)
export async function cambiarClave(p, user) {
  const tabla = TABLA_POR_ROL[user.role];
  const u = await una(`SELECT id, clave_hash FROM ${tabla} WHERE id = ?`, [user.id]);
  if (!u || !verificar(p.actual, u.clave_hash)) throw new ApiError(CLAVE_ACTUAL_MAL);
  const nueva = validarClave(p.nueva);
  if (nueva === String(p.actual)) throw new ApiError("La nueva contraseña debe ser distinta de la actual.");
  await consulta(`UPDATE ${tabla} SET clave_hash = ? WHERE id = ?`, [hashClave(nueva), user.id]);
  return { mensaje: "Contraseña actualizada correctamente." };
}
