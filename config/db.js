import mysql from "mysql2/promise";

const host = process.env.DB_HOST || "127.0.0.1";
const esLocal = ["127.0.0.1", "localhost", "::1"].includes(host.toLowerCase());
const usarSsl =
  process.env.DB_SSL !== undefined && process.env.DB_SSL !== ""
    ? ["true", "1", "si"].includes(process.env.DB_SSL.toLowerCase())
    : !esLocal;

const sslConfig = usarSsl
  ? process.env.DB_CA_CERT
    ? { ca: process.env.DB_CA_CERT.replace(/\\n/g, "\n"), rejectUnauthorized: true }
    : { rejectUnauthorized: false }
  : undefined;

export const pool = mysql.createPool({
  host,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "academia",
  ssl: sslConfig,
  charset: "utf8mb4",
  waitForConnections: true,
  connectionLimit: 10,
  decimalNumbers: true, // DECIMAL llega como número, no como texto
  dateStrings: true, // DATE llega como "2026-10-20" (sin problemas de zona horaria)
});

const TABLAS_REQUERIDAS = ["alumnos", "profesores", "direccion", "bimestres", "salones", "cursos"];

export async function probarConexion() {
  const c = await pool.getConnection();
  try {
    await c.ping();
    const [rows] = await c.query(
      "SELECT TABLE_NAME nombre FROM information_schema.tables WHERE table_schema = DATABASE()"
    );
    const existentes = new Set(rows.map((r) => String(r.nombre).toLowerCase()));
    const faltantes = TABLAS_REQUERIDAS.filter((t) => !existentes.has(t));
    if (faltantes.length) {
      console.warn(
        `ADVERTENCIA: Faltan tablas en la base '${process.env.DB_NAME || "academia"}': ${faltantes.join(", ")}. Importa base de datos/academiaEsparta.sql.`
      );
    }
    return { faltantes };
  } finally {
    c.release();
  }
}

// Helpers de consulta
export async function q(sql, args = [], conn = pool) {
  const [rows] = await conn.query(sql, args);
  return rows;
}
export async function one(sql, args = [], conn = pool) {
  const rows = await q(sql, args, conn);
  return rows[0] || null;
}
export async function col(sql, args = [], conn = pool) {
  const rows = await q(sql, args, conn);
  return rows.map((r) => Object.values(r)[0]);
}