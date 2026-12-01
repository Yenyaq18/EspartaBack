import jwt from "jsonwebtoken";

const SECRET = () => process.env.JWT_SECRET || "dev_secret";

export class ApiError extends Error {
  constructor(message, status = 200) {
    super(message);
    this.status = status;
  }
}

export function firmar(payload) {
  return jwt.sign(payload, SECRET(), { expiresIn: process.env.JWT_EXPIRES || "8h" });
}

// Lee el token "Authorization: Bearer ..." y devuelve el usuario (o lanza error)
export function usuarioDeRequest(req) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) throw new ApiError("Debes iniciar sesión.", 401);
  try {
    return jwt.verify(token, SECRET());
  } catch {
    throw new ApiError("Tu sesión expiró. Vuelve a iniciar sesión.", 401);
  }
}

export function exigirRol(user, roles) {
  if (!roles.includes(user.role)) throw new ApiError("No tienes permiso para esta acción.", 403);
}
