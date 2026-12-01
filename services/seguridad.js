import crypto from "node:crypto";
import { ApiError } from "../middleware/auth.js";

// Sin letras confusas (0/O, 1/l/I) para que se puedan leer y copiar sin errores
const MAYUS = "ABCDEFGHJKMNPQRSTUVWXYZ";
const MINUS = "abcdefghjkmnpqrstuvwxyz";
const DIGITOS = "23456789";
const SIMBOLOS = "@#$%&*+=?";
const TODOS = MAYUS + MINUS + DIGITOS;

const al = (set) => set[crypto.randomInt(set.length)];

// Clave aleatoria segura de 12 caracteres: mayúscula + minúscula + número + símbolo
export function generarClave(largo = 12) {
  const chars = [al(MAYUS), al(MINUS), al(DIGITOS), al(SIMBOLOS)];
  while (chars.length < largo) chars.push(al(TODOS));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

const PROHIBIDAS = ["12345678", "123456789", "password", "contraseña", "alumno2026", "profesor2026", "academia2026", "qwertyui", "11111111", "admin1234"];

// Reglas para las claves que elige una persona
export function validarClave(clave) {
  const c = String(clave ?? "");
  if (c.length < 8) throw new ApiError("La contraseña debe tener al menos 8 caracteres.");
  if (Buffer.byteLength(c) > 72) throw new ApiError("La contraseña es demasiado larga (máximo 72 caracteres).");
  if (!/[a-zA-Z]/.test(c) || !/\d/.test(c)) throw new ApiError("La contraseña debe tener letras y números.");
  if (PROHIBIDAS.includes(c.toLowerCase())) throw new ApiError("Esa contraseña es muy común. Elige otra.");
  return c;
}
