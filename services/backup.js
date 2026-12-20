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

const COLUMNAS_PERMITIDAS = {
  ajustes: new Set(["clave", "valor"]),
  salones: new Set(["id", "nombre"]),
  bimestres: new Set(["id", "nombre", "habilitado", "fecha_inicio", "fecha_fin"]),
  cursos: new Set(["id", "nombre", "area", "horas"]),
  profesores: new Set(["id", "usuario", "clave_hash", "nombre_completo", "email", "activo"]),
  direccion: new Set(["id", "usuario", "clave_hash", "nombre", "rol"]),
  alumnos: new Set(["id", "nombre", "usuario", "clave_hash", "salon_id", "tutor", "activo"]),
  profesor_curso: new Set(["profesor_id", "curso_id"]),
  profesor_salon: new Set(["profesor_id", "salon_id"]),
  matriculas: new Set(["alumno_id", "curso_id"]),
  evaluaciones: new Set(["id", "bimestre_id", "salon_id", "curso_id", "tipo", "fecha", "orden"]),
  notas: new Set(["id", "evaluacion_id", "alumno_id", "nota", "sin_nota"]),
  asistencia: new Set(["id", "alumno_id", "fecha", "estado"]),
  documentos_curso: new Set([
    "id",
    "curso_id",
    "nombre_archivo",
    "mime_type",
    "tamano_bytes",
    "contenido",
    "subido_por_rol",
    "subido_por_id",
    "subido_por_nombre",
    "creado_en",
  ]),
  agenda_tareas: new Set(["id", "usuario_rol", "usuario_id", "texto", "fecha", "prioridad", "completada", "creado_en"]),
};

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
  const [rows, statsRow] = await Promise.all([
    q(
      `SELECT id, etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json,
              DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s') creado_en
         FROM copias_seguridad
        ORDER BY creado_en DESC, id DESC`
    ),
    one(
      `SELECT
         (SELECT COUNT(*) FROM alumnos) alumnos,
         (SELECT COUNT(*) FROM profesores) profesores,
         (SELECT COUNT(*) FROM cursos) cursos,
         (SELECT COUNT(*) FROM evaluaciones) evaluaciones,
         (SELECT COUNT(*) FROM notas) notas,
         (SELECT COUNT(*) FROM asistencia) asistencia,
         (SELECT COUNT(*) FROM documentos_curso) documentos_curso`
    ),
  ]);

  const estadisticas = {
    alumnos: Number(statsRow?.alumnos || 0),
    profesores: Number(statsRow?.profesores || 0),
    cursos: Number(statsRow?.cursos || 0),
    evaluaciones: Number(statsRow?.evaluaciones || 0),
    notas: Number(statsRow?.notas || 0),
    asistencia: Number(statsRow?.asistencia || 0),
    documentos_curso: Number(statsRow?.documentos_curso || 0),
  };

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

      const permitidas = COLUMNAS_PERMITIDAS[tabla];
      const cols = Object.keys(filas[0]).filter((c) => permitidas?.has(c));
      if (!cols.length) continue;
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

async function cargarCopiaParaConsulta(idParam) {
  const idStr = str(idParam);
  let row;
  if (!idStr || idStr === "anterior") {
    row =
      (await one(
        `SELECT id, etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json,
                DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s') creado_en, contenido_gz
           FROM copias_seguridad
          WHERE etiqueta LIKE '%nuevo año%' OR tipo = 'pre_restauracion'
          ORDER BY creado_en DESC, id DESC LIMIT 1`
      )) ||
      (await one(
        `SELECT id, etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json,
                DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s') creado_en, contenido_gz
           FROM copias_seguridad
          ORDER BY creado_en DESC, id DESC LIMIT 1`
      ));
    if (!row) {
      throw new ApiError("Aún no hay copias de seguridad ni cierres de año guardados para consultar.", 404);
    }
  } else {
    const id = Number(idStr);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError("Identificador de copia inválido.", 400);
    row = await one(
      `SELECT id, etiqueta, creado_por, tipo, total_registros, tamano_bytes, resumen_json,
              DATE_FORMAT(creado_en, '%Y-%m-%d %H:%i:%s') creado_en, contenido_gz
         FROM copias_seguridad WHERE id = ?`,
      [id]
    );
    if (!row) throw new ApiError("Copia de seguridad no encontrada.", 404);
  }
  const snapshot = JSON.parse(zlib.gunzipSync(row.contenido_gz).toString("utf8"));
  return { meta: mapCopia(row), snapshot };
}

export async function consultarCopia(p) {
  await asegurarTablasSistema();
  const { meta, snapshot } = await cargarCopiaParaConsulta(p.id);
  const t = snapshot.tablas || {};

  const salonesById = new Map((t.salones || []).map((s) => [s.id, s.nombre]));
  const cursosById = new Map((t.cursos || []).map((c) => [c.id, c.nombre]));
  const bimsById = new Map((t.bimestres || []).map((b) => [b.id, b.nombre]));
  const alumnosList = (t.alumnos || []).map((a) => ({
    id: a.id,
    nombre: a.nombre,
    usuario: a.usuario,
    salon: salonesById.get(a.salon_id) || "—",
    tutor: a.tutor || "",
    activo: Boolean(a.activo),
  }));
  const alumnosById = new Map(alumnosList.map((a) => [a.id, a]));

  // Construir vista de notas por (bimestre, salon, curso, alumno)
  const evalsById = new Map((t.evaluaciones || []).map((e) => [e.id, e]));
  const notasPorGrupo = new Map();
  for (const n of t.notas || []) {
    const ev = evalsById.get(n.evaluacion_id);
    const al = alumnosById.get(n.alumno_id);
    if (!ev || !al) continue;
    const bimNombre = bimsById.get(ev.bimestre_id) || `BIM ${ev.bimestre_id}`;
    const salNombre = salonesById.get(ev.salon_id) || al.salon;
    const curNombre = cursosById.get(ev.curso_id) || `Curso ${ev.curso_id}`;
    const key = `${bimNombre}||${salNombre}||${curNombre}||${al.id}`;
    if (!notasPorGrupo.has(key)) {
      notasPorGrupo.set(key, {
        bimestre: bimNombre,
        salon: salNombre,
        curso: curNombre,
        alumno: al.nombre,
        valores: [],
        evaluaciones: [],
      });
    }
    const g = notasPorGrupo.get(key);
    const valTexto = n.sin_nota ? "S.N." : n.nota === null || n.nota === undefined ? "" : String(n.nota);
    g.evaluaciones.push({
      tipo: ev.tipo,
      fecha: String(ev.fecha || "").slice(0, 10),
      nota: valTexto,
    });
    if (!n.sin_nota && n.nota !== null && n.nota !== undefined && Number.isFinite(Number(n.nota))) {
      g.valores.push(Number(n.nota));
    }
  }

  const notasResumen = Array.from(notasPorGrupo.values())
    .map((g) => ({
      bimestre: g.bimestre,
      salon: g.salon,
      curso: g.curso,
      alumno: g.alumno,
      promedio: g.valores.length ? Number((g.valores.reduce((a, b) => a + b, 0) / g.valores.length).toFixed(1)) : null,
      evaluaciones: g.evaluaciones,
    }))
    .sort((a, b) => a.bimestre.localeCompare(b.bimestre) || a.salon.localeCompare(b.salon) || a.curso.localeCompare(b.curso) || a.alumno.localeCompare(b.alumno));

  // Resumen de asistencia por alumno
  const asistMap = new Map();
  for (const al of alumnosList) {
    asistMap.set(al.id, { alumno: al.nombre, salon: al.salon, P: 0, T: 0, A: 0, total: 0 });
  }
  for (const r of t.asistencia || []) {
    const item = asistMap.get(r.alumno_id);
    if (!item) continue;
    if (r.estado === "P" || r.estado === "T" || r.estado === "A") {
      item[r.estado]++;
      item.total++;
    }
  }
  const asistenciaResumen = Array.from(asistMap.values()).sort((a, b) => a.salon.localeCompare(b.salon) || a.alumno.localeCompare(b.alumno));

  // Documentos sin blob binario
  const documentos = (t.documentos_curso || []).map((d) => ({
    id: d.id,
    curso: cursosById.get(d.curso_id) || `Curso ${d.curso_id}`,
    nombre: d.nombre_archivo,
    tamano_bytes: Number(d.tamano_bytes || 0),
    subido_por: d.subido_por_nombre || d.subido_por_rol || "",
    creado_en: d.creado_en || "",
  }));

  return {
    copia: meta,
    bimestres: (t.bimestres || []).map((b) => b.nombre),
    salones: (t.salones || []).map((s) => s.nombre),
    cursos: (t.cursos || []).map((c) => ({ id: c.id, nombre: c.nombre, area: c.area, horas: c.horas })),
    alumnos: alumnosList.sort((a, b) => a.salon.localeCompare(b.salon) || a.nombre.localeCompare(b.nombre)),
    notasResumen,
    asistenciaResumen,
    documentos,
  };
}

export async function descargarDocDeCopia(p) {
  await asegurarTablasSistema();
  const docId = Number(p.doc_id);
  if (!Number.isInteger(docId) || docId <= 0) throw new ApiError("Documento inválido.", 400);
  const { snapshot } = await cargarCopiaParaConsulta(p.id);
  const doc = (snapshot.tablas?.documentos_curso || []).find((d) => Number(d.id) === docId);
  if (!doc) throw new ApiError("Documento no encontrado en esa copia.", 404);
  const buf = deserializarValor(doc.contenido);
  if (!Buffer.isBuffer(buf)) throw new ApiError("El documento no contiene datos descargables.", 400);
  return {
    archivo: buf,
    mime: doc.mime_type || "application/pdf",
    nombre: doc.nombre_archivo || "documento.pdf",
    inline: false,
  };
}
