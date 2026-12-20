import { usuarioDeRequest, exigirRol, ApiError, esProduccion } from "../middleware/auth.js";
import * as auth from "../services/auth.js";
import * as prof from "../services/profesor.js";
import * as est from "../services/estudiante.js";
import * as dir from "../services/director.js";
import * as pdf from "../services/pdf.js";
import * as docs from "../services/documentos.js";
import * as backup from "../services/backup.js";
import * as agenda from "../services/agenda.js";
import { revisarBloqueo, registrarFallo, limpiarFallos, exigirLimiteTasa } from "../middleware/limiter.js";

const PUB = null; // sin login
const PROF = ["admin", "director"]; // profesor y director
const DIR = ["director"];
const TODOS = ["admin", "director", "estudiante"];

// acción -> [roles permitidos, método HTTP permitido, función(parámetros, usuario)]
const ACCIONES = {
  // --- login y seguridad (POST obligatorio para no exponer claves en la URL) ---
  login_auto: [PUB, "POST", (p) => auth.loginAuto(p)],
  cambiar_clave: [TODOS, "POST", auth.cambiarClave],

  // --- profesor (y director) ---
  get_config: [PROF, "GET", prof.getConfig],
  get_alumnos: [PROF, "GET", (p, u) => prof.getAlumnos(p, u)],
  get_alumnos_por_salon: [PROF, "GET", (_p, u) => prof.getAlumnosPorSalon(u)],
  get_notas_bim: [PROF, "GET", prof.getNotasBim],
  get_informe: [PROF, "GET", (p, u) => prof.getInforme(p, u)],
  guardar_notas: [PROF, "POST", prof.guardarNotas],
  editar_nota: [PROF, "POST", prof.editarNota],
  agregar_alumno: [PROF, "POST", (p, u) => prof.agregarAlumno(p, u)],
  detalle_alumno: [PROF, "GET", (p, u) => prof.detalleAlumno(p, u)],
  get_alumnos_inactivos: [PROF, "GET", (_p, u) => prof.getAlumnosInactivos(u)],
  editar_alumno: [PROF, "POST", (p, u) => prof.editarAlumno(p, u)],
  eliminar_alumno: [PROF, "POST", (p, u) => prof.eliminarAlumno(p, u)],
  restaurar_alumno: [PROF, "POST", (p, u) => prof.restaurarAlumno(p, u)],
  get_asistencia_dia: [PROF, "GET", (p, u) => prof.getAsistenciaDia(p, u)],
  guardar_asistencia: [PROF, "POST", (p, u) => prof.guardarAsistencia(p, u)],

  // --- estudiante (solo ve lo suyo) ---
  get_notas: [TODOS, "GET", est.getNotas],
  get_asist: [TODOS, "GET", est.getAsist],
  get_todo: [TODOS, "GET", est.getTodo],

  // --- director ---
  dir_bimestres: [DIR, "GET", () => dir.dirBimestres()],
  set_bimestre: [DIR, "POST", (p) => dir.setBimestre(p)],
  dir_aulas: [DIR, "GET", () => dir.dirAulas()],
  dir_profesores: [DIR, "GET", () => dir.dirProfesores()],
  dir_cursos: [DIR, "GET", () => dir.dirCursos()],
  dir_guardar_curso: [DIR, "POST", (p) => dir.dirGuardarCurso(p)],
  dir_prof_curso: [DIR, "POST", (p) => dir.dirProfCurso(p)],
  dir_agregar_profesor: [DIR, "POST", (p) => dir.dirAgregarProfesor(p)],
  dir_editar_profesor: [DIR, "POST", (p) => dir.dirEditarProfesor(p)],
  dir_eliminar_profesor: [DIR, "POST", (p) => dir.dirEliminarProfesor(p)],
  dir_restaurar_profesor: [DIR, "POST", (p) => dir.dirRestaurarProfesor(p)],
  dir_resumen: [DIR, "GET", () => dir.dirResumen()],
  dir_promedios: [DIR, "GET", () => dir.dirPromedios()],

  // --- PDF ---
  pdf_informe: [TODOS, "GET", pdf.pdfInforme],
  pdf_registro: [PROF, "GET", (p, u) => pdf.pdfRegistro(p, u)],
  pdf_asistencia: [PROF, "GET", (p, u) => pdf.pdfAsistencia(p, u, (x, usr) => prof.getAsistenciaDia(x, usr))],

  // --- documentos por curso (persistentes en BD) ---
  listar_documentos: [TODOS, "GET", docs.listarDocumentos],
  subir_documento: [PROF, "POST", docs.subirDocumento],
  descargar_documento: [TODOS, "GET", docs.descargarDocumento],
  eliminar_documento: [PROF, "POST", docs.eliminarDocumento],

  // --- copias de seguridad (solo director) ---
  dir_copias_listar: [DIR, "GET", () => backup.listarCopias()],
  dir_copia_crear: [DIR, "POST", (p, u) => backup.crearCopia(p, u)],
  dir_copia_descargar: [DIR, "GET", (p, u) => backup.descargarCopia(p, u)],
  dir_copia_consultar: [DIR, "GET", (p) => backup.consultarCopia(p)],
  dir_copia_descargar_doc: [DIR, "GET", (p) => backup.descargarDocDeCopia(p)],
  dir_copia_restaurar: [DIR, "POST", backup.restaurarCopia],
  dir_copia_eliminar: [DIR, "POST", (p) => backup.eliminarCopia(p)],
  dir_nuevo_anio: [DIR, "POST", (p, u) => backup.iniciarNuevoAnio(p, u)],

  // --- agenda personal de tareas con alertas (profesor y director) ---
  agenda_listar: [PROF, "GET", agenda.listarTareas],
  agenda_crear: [PROF, "POST", agenda.crearTarea],
  agenda_alternar: [PROF, "POST", agenda.alternarTarea],
  agenda_eliminar: [PROF, "POST", agenda.eliminarTarea],
};

const ACCIONES_PESADAS = new Set([
  "dir_copia_crear",
  "dir_copia_restaurar",
  "dir_nuevo_anio",
  "subir_documento",
]);

export default async function api(req, res) {
  const action = req.method === "POST" ? req.body?.action || req.query?.action : req.query?.action;
  try {
    exigirLimiteTasa(`api|${req.ip}`, 240, 60 * 1000);
    const entrada = ACCIONES[action];
    if (!entrada) throw new ApiError("Acción no válida: " + action, 400);
    const [roles, metodo, fn] = entrada;
    if (req.method !== metodo) {
      throw new ApiError(`Método no permitido para ${action}. Usa ${metodo}.`, 405);
    }
    const p = metodo === "POST" ? { ...(req.body || {}), action } : { ...(req.query || {}) };

    let user = null;
    const esLogin = action === "login_auto";
    const esCambioClave = action === "cambiar_clave";
    const usuarioNorm = String(p.usuario ?? "").trim().toLowerCase();
    const kUser = `u|${req.ip}|${usuarioNorm}`;
    const kUserGlobal = `ug|${usuarioNorm}`;
    const kIp = `ip|${req.ip}`;
    if (esLogin) revisarBloqueo(kUser, kUserGlobal, kIp);

    if (roles) {
      user = await usuarioDeRequest(req);
      exigirRol(user, roles);
    }

    if (ACCIONES_PESADAS.has(action)) {
      const idTasa = user ? `heavy|${user.role}|${user.id}` : `heavy|${req.ip}`;
      exigirLimiteTasa(idTasa, 20, 60 * 1000, "Has realizado muchas operaciones seguidas. Espera un minuto.");
    }

    const kClave = esCambioClave && user ? `pwd|${req.ip}|${user.role}|${user.id}` : null;
    if (kClave) revisarBloqueo(kClave);

    let r;
    try {
      r = await fn(p, user, req.file);
    } catch (err) {
      if (esLogin && err instanceof ApiError && err.message === auth.MAL) {
        registrarFallo(kUser, 5);
        registrarFallo(kUserGlobal, 15);
        registrarFallo(kIp, 40);
      }
      if (kClave && err instanceof ApiError && err.message === auth.CLAVE_ACTUAL_MAL) {
        registrarFallo(kClave, 5);
      }
      throw err;
    }

    if (esLogin) {
      limpiarFallos(kUser);
      limpiarFallos(kUserGlobal);
    }
    if (kClave) limpiarFallos(kClave);

    if (r && r.pdf) {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${r.nombre}"`);
      res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
      return res.send(r.pdf);
    }
    if (r && r.archivo) {
      res.setHeader("Content-Type", r.mime || "application/octet-stream");
      const nombreSeguro = String(r.nombre || "archivo").replace(/["\r\n]/g, "_");
      res.setHeader("Content-Disposition", `${r.inline ? "inline" : "attachment"}; filename="${nombreSeguro}"`);
      res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
      return res.send(r.archivo);
    }
    res.json({ ok: true, ...r });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    if (!(e instanceof ApiError)) console.error(e);
    const msg =
      e instanceof ApiError
        ? e.message
        : esProduccion()
          ? "Error interno del servidor."
          : "Error del servidor: " + e.message;
    res.status(status === 200 ? 200 : status).json({ ok: false, error: msg });
  }
}
