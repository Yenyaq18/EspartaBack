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
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  connectTimeout: 10000,
  decimalNumbers: true, // DECIMAL llega como número, no como texto
  dateStrings: true, // DATE llega como "2026-10-20" (sin problemas de zona horaria)
});

const TABLAS_REQUERIDAS = ["alumnos", "profesores", "direccion", "bimestres", "salones", "cursos"];

const SQL_TABLAS_SISTEMA = [
  `CREATE TABLE IF NOT EXISTS documentos_curso (
    id INT AUTO_INCREMENT PRIMARY KEY,
    curso_id INT NOT NULL,
    nombre_archivo VARCHAR(255) NOT NULL,
    mime_type VARCHAR(120) NOT NULL DEFAULT 'application/pdf',
    tamano_bytes INT NOT NULL,
    contenido LONGBLOB NOT NULL,
    subido_por_rol ENUM('admin','director') NOT NULL,
    subido_por_id INT NOT NULL,
    subido_por_nombre VARCHAR(120) NULL,
    creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_doc_curso (curso_id),
    FOREIGN KEY (curso_id) REFERENCES cursos(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS copias_seguridad (
    id INT AUTO_INCREMENT PRIMARY KEY,
    etiqueta VARCHAR(150) NOT NULL,
    creado_por VARCHAR(100) NULL,
    tipo ENUM('manual','pre_restauracion') NOT NULL DEFAULT 'manual',
    total_registros INT NOT NULL DEFAULT 0,
    tamano_bytes INT NOT NULL DEFAULT 0,
    resumen_json TEXT NULL,
    contenido_gz LONGBLOB NOT NULL,
    creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS agenda_tareas (
    id INT AUTO_INCREMENT PRIMARY KEY,
    usuario_rol ENUM('admin','director') NOT NULL,
    usuario_id INT NOT NULL,
    texto VARCHAR(300) NOT NULL,
    fecha DATE NOT NULL,
    prioridad ENUM('normal','alta') NOT NULL DEFAULT 'normal',
    completada TINYINT(1) NOT NULL DEFAULT 0,
    creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_agenda_usuario (usuario_rol, usuario_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

let tablasSistemaPromesa = null;

export async function asegurarTablasSistema() {
  if (!tablasSistemaPromesa) {
    tablasSistemaPromesa = (async () => {
      for (const sql of SQL_TABLAS_SISTEMA) {
        await pool.query(sql);
      }
      const [colActivo] = await pool.query(
        `SELECT 1 x FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'profesores' AND COLUMN_NAME = 'activo'`
      );
      if (!colActivo.length) {
        await pool.query("ALTER TABLE profesores ADD COLUMN activo TINYINT(1) NOT NULL DEFAULT 1");
      }
    })().catch((err) => {
      tablasSistemaPromesa = null;
      throw err;
    });
  }
  return tablasSistemaPromesa;
}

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
    } else {
      await asegurarTablasSistema();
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