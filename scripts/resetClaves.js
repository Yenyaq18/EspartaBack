// ================================================================
//  Genera contraseñas NUEVAS, ALEATORIAS y SEGURAS para los usuarios
//  y las guarda cifradas (bcrypt) en la base de datos.
//
//  Uso (dentro de la carpeta backend):
//    npm run claves                              -> solo muestra qué haría (no cambia nada)
//    npm run claves -- --confirmar               -> cambia TODAS (alumnos, profesores y direccion)
//    npm run claves -- --confirmar --solo=alumnos        (alumnos | profesores | direccion)
//    npm run claves -- --confirmar --usuario=AUGUSTO     (una sola persona)
//
//  Crea el archivo claves_nuevas_AAAA-MM-DD.csv con las claves en texto para ENTREGARLAS.
//  Ese archivo NO se sube a GitHub (está en .gitignore). Bórralo cuando termines de repartirlo.
// ================================================================
import "dotenv/config";
import fs from "node:fs";
import bcrypt from "bcryptjs";
import { pool, q } from "../config/db.js";
import { generarClave } from "../services/seguridad.js";

const arg = (nombre) => (process.argv.find((a) => a.startsWith(`--${nombre}=`)) || "").split("=")[1];
const confirmar = process.argv.includes("--confirmar");
const solo = arg("solo");
const usuario = arg("usuario");

const GRUPOS = {
  alumnos: {
    tipo: "Alumno",
    sql: "SELECT a.id, a.usuario, a.nombre, s.nombre extra FROM alumnos a JOIN salones s ON s.id=a.salon_id WHERE a.activo=1",
    tabla: "alumnos",
    orden: "ORDER BY s.nombre, a.nombre",
    filtro: "a.usuario",
  },
  profesores: {
    tipo: "Profesor",
    sql: "SELECT id, usuario, COALESCE(nombre_completo, usuario) nombre, '' extra FROM profesores",
    tabla: "profesores",
    orden: "ORDER BY usuario",
    filtro: "usuario",
  },
  direccion: {
    tipo: "Director/Admin",
    sql: "SELECT id, usuario, nombre, rol extra FROM direccion",
    tabla: "direccion",
    orden: "ORDER BY usuario",
    filtro: "usuario",
  },
};

const seleccion = Object.entries(GRUPOS).filter(([k]) => !solo || k === solo);
if (!seleccion.length) {
  console.error(`--solo debe ser: alumnos, profesores o direccion`);
  process.exit(1);
}

const filas = [];
for (const [, g] of seleccion) {
  const where = usuario ? ` AND ${g.filtro} = ?` : "";
  const sql = g.sql.includes("WHERE") ? g.sql + where : g.sql + (usuario ? ` WHERE ${g.filtro} = ?` : "");
  const usuarios = await q(`${sql} ${g.orden}`, usuario ? [usuario] : []);
  for (const u of usuarios) {
    const clave = generarClave();
    if (confirmar) await q(`UPDATE ${g.tabla} SET clave_hash = ? WHERE id = ?`, [await bcrypt.hash(clave, 12), u.id]);
    filas.push([g.tipo, u.usuario, u.nombre, u.extra, clave]);
  }
}

if (!filas.length) {
  console.log("No se encontró ningún usuario con ese filtro.");
  process.exit(0);
}

if (!confirmar) {
  console.log(`Vista previa: se cambiarían ${filas.length} contraseñas (${seleccion.map(([k]) => k).join(", ")}).`);
  console.log("No se modificó nada. Para aplicar los cambios agrega  --confirmar");
  process.exit(0);
}

const csv = ["Tipo;Usuario;Nombre;Salon/Rol;Contrasena", ...filas.map((f) => f.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";"))].join("\r\n");
const archivo = `claves_nuevas_${new Date().toISOString().slice(0, 10)}.csv`;
fs.writeFileSync(archivo, "\ufeff" + csv, "utf8"); // BOM para que Excel respete las tildes
console.log(`Listo: ${filas.length} contraseñas cambiadas y cifradas en la base de datos.`);
console.log(`Archivo con las claves para entregar: ${archivo}`);
console.log("IMPORTANTE: no lo subas a GitHub y bórralo cuando termines de entregar las claves.");
await pool.end();
