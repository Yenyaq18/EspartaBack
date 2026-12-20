import zlib from "node:zlib";
import { asegurarTablasSistema, one, pool, q } from "../config/db.js";
import { ApiError } from "../middleware/auth.js";
import { str } from "./utils.js";

// Orden respeta dependencias de claves foráneas (padres primero, hijos después)
const TABLAS_RESPALDO = [
  "ajustes",
  "salones",
  "bimestres",
  "cursos",
  "profesores",
  "direccion",
  "alumnos",
  "profesor_curso",
  "profesor_salon",
  "matriculas",
  "evaluaciones",
  "notas",
  "asistencia",
  "documentos_curso",
  "agenda_tareas",
];

const TABLAS_OBLIGATORIAS = ["salones", "bimestres", "cursos", "profesores", "direccion", "alumnos"];

function formatearFechaHoraSql(d) {
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

function serializarValor(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return { __tipo: "buffer_b64", data: v.toString("base64") };
  if (v instanceof Date) return formatearFechaHoraSql(v);
  return v;
}

function deserializarValor(v) {
  if (v && typeof v === "object" && v.__tipo === "buffer_b64" && typeof v.data === "string") {
    return Buffer.from(v.data, "base64");
  }
  return v;
}

function escaparSql(v) {
  if (v === null || v === undefined) return "NULL";
  if (Buffer.isBuffer(v)) return `X'${v.toString("hex")}'`;
  if (v && typeof v === "object" && v.__tipo === "buffer_b64" && typeof v.data === "string") {
    return `X'${Buffer.from(v.data, "base64").toString("hex")}'`;
  }
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (v instanceof Date) return `'${formatearFechaHoraSql(v)}'`;
  const txt = String(v)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\0/g, "\\0");
  return `'${txt}'`;
}

async function generarSnapshot(creadoPor) {
  const conn = await pool.getConnection();
  const tablas = {};
  const resumen = {};
  let totalRegistros = 0;

  try {
    await conn.beginTransaction();
    for (const tabla of TABLAS_RESPALDO) {
      const [rows] = await conn.query(`SELECT * FROM \`${tabla}\``);
      const limpias = rows.map((row) => {
        const obj = {};
        for (const [k, v] of Object.entries(row)) obj[k] = serializarValor(v);
        return obj;
      });
      tablas[tabla] = limpias;
      resumen[tabla] = limpias.length;
      totalRegistros += limpias.length;
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  return {
    version: 1,
    app: "academyEsparta",
    generado_en: new Date().toISOString(),
    creado_por: creadoPor || "director",
    total_registros: totalRegistros,
    resumen,
    tablas,
  };
}

function generarSqlDeSnapshot(snapshot) {
  const lineas = [
    "-- ================================================================",
    "--  COPIA DE SEGURIDAD - ACADEMIA ESPARTA",
    `--  Generado: ${snapshot.generado_en}`,
    `--  Creado por: ${snapshot.creado_por}`,
    `--  Total de registros: ${snapshot.total_registros}`,
    "-- ================================================================",
    "SET NAMES utf8mb4;",
    "SET FOREIGN_KEY_CHECKS=0;",
    "",
  ];

  for (const tabla of [...TABLAS_RESPALDO].reverse()) {
    lineas.push(`DELETE FROM \`${tabla}\`;`);
  }
  lineas.push("");

  for (const tabla of TABLAS_RESPALDO) {
    const filas = snapshot.tablas[tabla] || [];
    if (!filas.length) continue;
    const cols = Object.keys(filas[0]);
    const colsSql = cols.map((c) => `\`${c}\``).join(", ");
    const bloqueSize = 100;
    for (let i = 0; i < filas.length; i += bloqueSize) {
      const lote = filas.slice(i, i + bloqueSize);
      const values = lote
        .map((fila) => `(${cols.map((c) => escaparSql(fila[c])).join(", ")})`)
        .join(",\n  ");
      lineas.push(`INSERT INTO \`${tabla}\` (${colsSql}) VALUES\n  ${values};`);
    }
    lineas.push("");
  }

  lineas.push("SET FOREIGN_KEY_CHECKS=1;");
  return lineas.join("\n");
}

function validarSnapshot(payload) {
  if (!payload || typeof payload !== "object" || payload.app !== "academyEsparta" || !payload.tablas || typeof payload.tablas !== "object") {
    throw new ApiError("El archivo de respaldo no tiene un formato válido de Academia Esparta.", 400);
  }
  for (const tabla of TABLAS_OBLIGATORIAS) {
    if (!Array.isArray(payload.tablas[tabla])) {
      throw new ApiError(`El respaldo está incompleto: falta la tabla "${tabla}".`, 400);
    }
  }
  if (payload.tablas.direccion.length === 0) {
    throw new ApiError("El respaldo no contiene cuentas de dirección; se canceló para evitar bloqueo de acceso.", 400);
  }
}

function mapCopia(r) {
  let resumen = {};
  try {
    resumen = r.resumen_json ? JSON.parse(r.resumen_json) : {};
  } catch {
    resumen = {};
  }
  return {
    id: r.id,
    etiqueta: r.etiqueta,
    creado_por: r.creado_por,
    tipo: r.tipo,
    total_registros: Number(r.total_registros || 0),
    tamano_bytes: Number(r.tamano_bytes || 0),
    resumen,
    creado_en: r.creado_en,
  };
}

export async function listarCopias() {
  await asegurarTablasSistema();
  const rows = await q(
    `SELECT id, etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json,
            DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s') creado_en
       FROM copias_seguridad
      ORDER BY creado_en DESC, id DESC`
  );

  const estadisticas = {};
  for (const t of ["alumnos", "profesores", "cursos", "evaluaciones", "notas", "asistencia", "documentos_curso"]) {
    const r = await one(`SELECT COUNT(*) c FROM \`${t}\``);
    estadisticas[t] = Number(r?.c || 0);
  }

  return {
    copias: rows.map(mapCopia),
    estadisticas,
  };
}

export async function crearCopia(p, user, tipo = "manual") {
  await asegurarTablasSistema();
  const nombreAutor = String(user?.nombre || user?.usuario || "director").slice(0, 100);
  const snapshot = await generarSnapshot(nombreAutor);
  const jsonBuf = Buffer.from(JSON.stringify(snapshot), "utf8");
  const gzBuf = zlib.gzipSync(jsonBuf);

  const ahora = new Date();
  const fechaBonita = ahora.toLocaleString("es-PE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const etiqueta = str(p?.etiqueta).slice(0, 150) || `Copia de seguridad (${fechaBonita})`;

  const ins = await q(
    `INSERT INTO copias_seguridad
      (etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json, contenido_gz)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      etiqueta,
      nombreAutor,
      tipo === "pre_restauracion" ? "pre_restauracion" : "manual",
      snapshot.total_registros,
      gzBuf.length,
      JSON.stringify(snapshot.resumen),
      gzBuf,
    ]
  );

  const creada = await one(
    `SELECT id, etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json,
            DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s') creado_en
       FROM copias_seguridad WHERE id = ?`,
    [ins.insertId]
  );

  return {
    mensaje: "Copia de seguridad creada y guardada correctamente.",
    copia: mapCopia(creada),
  };
}

export async function descargarCopia(p, user) {
  await asegurarTablasSistema();
  const formato = str(p.formato).toLowerCase() === "sql" ? "sql" : "json";
  const idRaw = str(p.id);
  let snapshot;
  let sufijoFecha = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");

  if (!idRaw || idRaw === "actual") {
    snapshot = await generarSnapshot(user?.nombre || user?.usuario || "director");
  } else {
    const id = Number(idRaw);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError("Identificador de copia inválido.", 400);
    const row = await one(
      "SELECT id, DATE_FORMAT(creado_en, '%Y-%m-%d_%H-%i') f, contenido_gz FROM copias_seguridad WHERE id = ?",
      [id]
    );
    if (!row) throw new ApiError("Copia de seguridad no encontrada.", 404);
    snapshot = JSON.parse(zlib.gunzipSync(row.contenido_gz).toString("utf8"));
    sufijoFecha = row.f || sufijoFecha;
  }

  if (formato === "sql") {
    const sqlText = generarSqlDeSnapshot(snapshot);
    return {
      archivo: Buffer.from(sqlText, "utf8"),
      mime: "application/sql; charset=utf-8",
      nombre: `backup_academia_${sufijoFecha}.sql`,
      inline: false,
    };
  }

  const jsonText = JSON.stringify(snapshot, null, 2);
  return {
    archivo: Buffer.from(jsonText, "utf8"),
    mime: "application/json; charset=utf-8",
    nombre: `backup_academia_${sufijoFecha}.json`,
    inline: false,
  };
}

export async function restaurarCopia(p, user, file) {
  await asegurarTablasSistema();
  let payload;

  if (file && Buffer.isBuffer(file.buffer) && file.size > 0) {
    try {
      const esGzip = file.buffer[0] === 0x1f && file.buffer[1] === 0x8b;
      const texto = (esGzip ? zlib.gunzipSync(file.buffer) : file.buffer).toString("utf8");
      payload = JSON.parse(texto);
    } catch {
      throw new ApiError("No se pudo leer el archivo de copia de seguridad (usa un .json exportado por el sistema).", 400);
    }
  } else if (p.id) {
    const id = Number(p.id);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError("Identificador de copia inválido.", 400);
    const row = await one("SELECT contenido_gz FROM copias_seguridad WHERE id = ?", [id]);
    if (!row) throw new ApiError("Copia de seguridad no encontrada.", 404);
    payload = JSON.parse(zlib.gunzipSync(row.contenido_gz).toString("utf8"));
  } else {
    throw new ApiError("Selecciona una copia guardada o sube un archivo .json de respaldo.", 400);
  }

  validarSnapshot(payload);

  // Respaldo de seguridad automático antes de reemplazar los datos actuales
  await crearCopia(
    { etiqueta: `Automática previa a restauración (${new Date().toLocaleDateString("es-PE")})` },
    user,
    "pre_restauracion"
  );

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");

    for (const tabla of [...TABLAS_RESPALDO].reverse()) {
      await conn.query(`DELETE FROM \`${tabla}\``);
    }

    for (const tabla of TABLAS_RESPALDO) {
      const filas = Array.isArray(payload.tablas[tabla]) ? payload.tablas[tabla] : [];
      if (!filas.length) continue;

      const cols = Object.keys(filas[0]);
      const colsSql = cols.map((c) => `\`${c}\``).join(", ");
      const placeholders = `(${cols.map(() => "?").join(", ")})`;
      const loteSize = tabla === "documentos_curso" ? 1 : 200;

      for (let i = 0; i < filas.length; i += loteSize) {
        const lote = filas.slice(i, i + loteSize);
        const sql = `INSERT INTO \`${tabla}\` (${colsSql}) VALUES ${lote.map(() => placeholders).join(", ")}`;
        const args = [];
        for (const fila of lote) {
          for (const c of cols) args.push(deserializarValor(fila[c]));
        }
        await conn.query(sql, args);
      }
    }

    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    await conn.commit();
  } catch (e) {
    await conn.query("SET FOREIGN_KEY_CHECKS = 1").catch(() => {});
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  return {
    mensaje: "Copia de seguridad restaurada correctamente. Se guardó un respaldo automático del estado anterior.",
    resumen: payload.resumen || {},
  };
}

export async function eliminarCopia(p) {
  await asegurarTablasSistema();
  const id = Number(p.id);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError("Identificador de copia inválido.", 400);
  const row = await one("SELECT id FROM copias_seguridad WHERE id = ?", [id]);
  if (!row) throw new ApiError("Copia de seguridad no encontrada.", 404);
  await q("DELETE FROM copias_seguridad WHERE id = ?", [id]);
  return { mensaje: "Copia de seguridad eliminada." };
}

export async function iniciarNuevoAnio(p, user) {
  await asegurarTablasSistema();
  const limpiarDocs = ["1", "true", "si"].includes(str(p?.limpiar_documentos).toLowerCase());

  await crearCopia(
    { etiqueta: `Automática previa a nuevo año (${new Date().toLocaleDateString("es-PE")})` },
    user,
    "pre_restauracion"
  );

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("DELETE FROM notas");
    await conn.query("DELETE FROM evaluaciones");
    await conn.query("DELETE FROM asistencia");
    if (limpiarDocs) {
      await conn.query("DELETE FROM documentos_curso");
    }
    const minBim = await one("SELECT MIN(id) min_id FROM bimestres", [], conn);
    if (minBim?.min_id) {
      await conn.query("UPDATE bimestres SET habilitado = CASE WHEN id = ? THEN 1 ELSE 0 END", [minBim.min_id]);
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  return {
    mensaje:
      "Sistema reiniciado para el nuevo año académico (alumnos, profesores, cursos y salones conservados). Se guardó una copia automática del año anterior.",
  };
}
