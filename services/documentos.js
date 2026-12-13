import path from "node:path";
import { asegurarTablasSistema, one, q } from "../config/db.js";
import { ApiError } from "../middleware/auth.js";
import { idDe, str } from "./utils.js";

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB

async function exigirCursoPermitido(user, cursoId) {
  if (user.role === "director") return;
  if (user.role === "admin") {
    const ok = await one("SELECT 1 x FROM profesor_curso WHERE profesor_id=? AND curso_id=?", [user.id, cursoId]);
    if (!ok) throw new ApiError("No tienes permiso para este curso.", 403);
    return;
  }
  throw new ApiError("No tienes permiso para esta acción.", 403);
}

function limpiarNombrePdf(nombreOriginal) {
  let nombre = String(nombreOriginal || "documento.pdf");
  try {
    // multer/busboy decodifica nombres multipart como latin1 por defecto
    const decodificado = Buffer.from(nombre, "latin1").toString("utf8");
    if (!decodificado.includes("\uFFFD")) nombre = decodificado;
  } catch {
    /* mantener original */
  }
  const base = path.basename(nombre).replace(/[\r\n\0"\\/:*?<>|]/g, "_").trim();
  const final = (base || "documento.pdf").slice(0, 200);
  return final.toLowerCase().endsWith(".pdf") ? final : `${final}.pdf`;
}

function mapDoc(r) {
  return {
    id: r.id,
    curso_id: r.curso_id,
    curso: r.curso,
    nombre: r.nombre_archivo,
    mime_type: r.mime_type,
    tamano_bytes: Number(r.tamano_bytes || 0),
    subido_por: r.subido_por_nombre || r.subido_por_rol,
    creado_en: r.creado_en,
  };
}

export async function listarDocumentos(p, user) {
  await asegurarTablasSistema();
  const filtroCurso = str(p.curso);
  const args = [];
  let where = "1=1";

  if (user.role === "admin") {
    where += " AND d.curso_id IN (SELECT curso_id FROM profesor_curso WHERE profesor_id=?)";
    args.push(user.id);
  } else if (user.role === "estudiante") {
    where += " AND d.curso_id IN (SELECT curso_id FROM matriculas WHERE alumno_id=?)";
    args.push(user.id);
  }

  if (filtroCurso) {
    where += " AND c.nombre = ?";
    args.push(filtroCurso);
  }

  const rows = await q(
    `SELECT d.id, d.curso_id, c.nombre curso, d.nombre_archivo, d.mime_type, d.tamano_bytes,
            d.subido_por_rol, d.subido_por_nombre,
            DATE_FORMAT(d.creado_en, '%Y-%m-%d %H:%i:%s') creado_en
       FROM documentos_curso d
       JOIN cursos c ON c.id = d.curso_id
      WHERE ${where}
      ORDER BY d.creado_en DESC, d.id DESC`,
    args
  );
  return { documentos: rows.map(mapDoc) };
}

export async function subirDocumento(p, user, file) {
  await asegurarTablasSistema();
  if (!file || !Buffer.isBuffer(file.buffer) || file.size === 0) {
    throw new ApiError("Selecciona un archivo PDF para subir.", 400);
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new ApiError("El PDF supera el límite máximo permitido de 10 MB.", 400);
  }
  const esPdfPorTipo =
    file.mimetype === "application/pdf" || String(file.originalname || "").toLowerCase().endsWith(".pdf");
  const cabeceraPdf = file.buffer.subarray(0, 5).toString("ascii") === "%PDF-";
  if (!esPdfPorTipo || !cabeceraPdf) {
    throw new ApiError("El archivo seleccionado no es un PDF válido.", 400);
  }

  const cursoNombre = str(p.curso);
  if (!cursoNombre) throw new ApiError("Falta indicar el curso.", 400);
  const cursoId = await idDe("cursos", cursoNombre, "Curso no existe.");
  await exigirCursoPermitido(user, cursoId);

  const nombreArchivo = limpiarNombrePdf(file.originalname);
  const subidoPorNombre = user.nombre || user.usuario || (user.role === "director" ? "Dirección" : "Profesor");

  const res = await q(
    `INSERT INTO documentos_curso
      (curso_id, nombre_archivo, mime_type, tamano_bytes, contenido, subido_por_rol, subido_por_id, subido_por_nombre)
     VALUES (?, ?, 'application/pdf', ?, ?, ?, ?, ?)`,
    [cursoId, nombreArchivo, file.size, file.buffer, user.role, user.id, String(subidoPorNombre).slice(0, 120)]
  );

  const creado = await one(
    `SELECT d.id, d.curso_id, c.nombre curso, d.nombre_archivo, d.mime_type, d.tamano_bytes,
            d.subido_por_rol, d.subido_por_nombre,
            DATE_FORMAT(d.creado_en, '%Y-%m-%d %H:%i:%s') creado_en
       FROM documentos_curso d
       JOIN cursos c ON c.id = d.curso_id
      WHERE d.id = ?`,
    [res.insertId]
  );

  return {
    mensaje: `Documento "${nombreArchivo}" guardado correctamente.`,
    documento: mapDoc(creado),
  };
}

export async function descargarDocumento(p, user) {
  await asegurarTablasSistema();
  const id = Number(p.id);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError("Documento inválido.", 400);

  const doc = await one(
    "SELECT id, curso_id, nombre_archivo, mime_type, contenido FROM documentos_curso WHERE id = ?",
    [id]
  );
  if (!doc) throw new ApiError("Documento no encontrado.", 404);

  if (user.role === "estudiante") {
    const m = await one("SELECT 1 x FROM matriculas WHERE alumno_id=? AND curso_id=?", [user.id, doc.curso_id]);
    if (!m) throw new ApiError("No tienes permiso para descargar este documento.", 403);
  } else {
    await exigirCursoPermitido(user, doc.curso_id);
  }

  return {
    archivo: doc.contenido,
    mime: doc.mime_type || "application/pdf",
    nombre: doc.nombre_archivo,
    inline: false,
  };
}

export async function eliminarDocumento(p, user) {
  await asegurarTablasSistema();
  const id = Number(p.id);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError("Documento inválido.", 400);

  const doc = await one("SELECT id, curso_id, nombre_archivo FROM documentos_curso WHERE id = ?", [id]);
  if (!doc) throw new ApiError("Documento no encontrado.", 404);

  await exigirCursoPermitido(user, doc.curso_id);
  await q("DELETE FROM documentos_curso WHERE id = ?", [id]);
  return { mensaje: `Documento "${doc.nombre_archivo}" eliminado.` };
}
