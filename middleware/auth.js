import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { one } from "../config/db.js";

const SECRETOS_INSEGUROS = new Set([
  "",
  "dev_secret",
  "cambia_esta_clave_por_un_texto_largo_y_secreto_2026",
]);

export const esProduccion = () =>
  process.env.NODE_ENV === "production" || Boolean(process.env.RENDER);

let secretoEfimero = null;

export function validarConfigSegura() {
  const s = String(process.env.JWT_SECRET || "").trim();
  if (esProduccion()) {
    if (SECRETOS_INSEGUROS.has(s) || s.length < 32) {
      secretoEfimero = crypto.randomBytes(32).toString("hex");
      console.error(
        "ADVERTENCIA CRITICA: JWT_SECRET no está configurado o es débil en producción. Se generó una clave temporal en memoria; configura JWT_SECRET (>=32 chars) en Render para que las sesiones persistan al reiniciar."
      );
    }
  } else if (SECRETOS_INSEGUROS.has(s)) {
    console.warn("ADVERTENCIA: Usando JWT_SECRET de desarrollo. Cámbialo antes de pasar a producción.");
  }
}

const SECRET = () => {
  if (secretoEfimero) return secretoEfimero;
  return process.env.JWT_SECRET || "dev_secret";
};

export class ApiError extends Error {
  constructor(message, status = 200) {
    super(message);
    this.status = status;
  }
}

export function huellaClave(claveHash) {
  return crypto
    .createHmac("sha256", SECRET())
    .update(String(claveHash ?? ""))
    .digest("hex")
    .slice(0, 16);
}

export function firmar(payload, claveHash) {
  return jwt.sign({ ...payload, sv: huellaClave(claveHash) }, SECRET(), {
    expiresIn: process.env.JWT_EXPIRES || "8h",
  });
}

// Lee el token "Authorization: Bearer ..." y verifica firma + estado vigente del usuario en BD
export async function usuarioDeRequest(req) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) throw new ApiError("Debes iniciar sesión.", 401);
  let user;
  try {
    user = jwt.verify(token, SECRET());
  } catch {
    throw new ApiError("Tu sesión expiró. Vuelve a iniciar sesión.", 401);
  }

  const consultas = {
    estudiante: "SELECT clave_hash, activo FROM alumnos WHERE id = ?",
    admin: "SELECT clave_hash, 1 activo FROM profesores WHERE id = ?",
    director: "SELECT clave_hash, 1 activo FROM direccion WHERE id = ?",
  };
  const sql = consultas[user.role];
  if (!sql) throw new ApiError("Sesión inválida.", 401);

  const row = await one(sql, [user.id]);
  if (!row || !row.activo) {
    throw new ApiError("Tu sesión ya no es válida. Vuelve a iniciar sesión.", 401);
  }
  if (user.sv) {
    const actual = Buffer.from(huellaClave(row.clave_hash));
    const tokenSv = Buffer.from(String(user.sv));
    if (actual.length !== tokenSv.length || !crypto.timingSafeEqual(actual, tokenSv)) {
      throw new ApiError("Tu contraseña cambió. Vuelve a iniciar sesión.", 401);
    }
  }
  return user;
}

export function exigirRol(user, roles) {
  if (!roles.includes(user.role)) throw new ApiError("No tienes permiso para esta acción.", 403);
}
