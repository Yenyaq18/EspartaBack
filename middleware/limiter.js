import { ApiError } from "./auth.js";

// Protección contra adivinar claves: 5 fallos por usuario (o 40 por IP) -> bloqueo de 15 minutos.
// Está en memoria: se reinicia si reinicias el servidor (suficiente para una academia; para más escala usa Redis).
const VENTANA = 15 * 60 * 1000;
const registro = new Map();

function estado(clave) {
  const e = registro.get(clave);
  return e && Date.now() - e.inicio <= VENTANA ? e : null;
}

export function revisarBloqueo(...claves) {
  for (const k of claves) {
    const e = estado(k);
    if (e && e.bloqueadoHasta > Date.now()) {
      const min = Math.ceil((e.bloqueadoHasta - Date.now()) / 60000);
      throw new ApiError(`Demasiados intentos fallidos. Intenta de nuevo en ${min} minuto(s).`, 429);
    }
  }
}

export function registrarFallo(clave, maximo) {
  const e = estado(clave) || { n: 0, inicio: Date.now(), bloqueadoHasta: 0 };
  e.n++;
  if (e.n >= maximo) e.bloqueadoHasta = Date.now() + VENTANA;
  registro.set(clave, e);
}

export const limpiarFallos = (clave) => registro.delete(clave);

const tasaPorVentana = new Map();

// Límite por minuto para proteger la API y operaciones pesadas (backups/subidas) contra abuso
export function exigirLimiteTasa(clave, maximo, ventanaMs = 60 * 1000, msg = "Demasiadas solicitudes. Espera un momento.") {
  const ahora = Date.now();
  const e = tasaPorVentana.get(clave);
  if (!e || ahora - e.inicio > ventanaMs) {
    tasaPorVentana.set(clave, { n: 1, inicio: ahora });
    return;
  }
  e.n++;
  if (e.n > maximo) throw new ApiError(msg, 429);
}

// Limpieza periódica para no acumular memoria
setInterval(() => {
  const ahora = Date.now();
  for (const [k, e] of registro) if (ahora - e.inicio > VENTANA && e.bloqueadoHasta < ahora) registro.delete(k);
  for (const [k, e] of tasaPorVentana) if (ahora - e.inicio > 5 * 60 * 1000) tasaPorVentana.delete(k);
}, 10 * 60 * 1000).unref();
