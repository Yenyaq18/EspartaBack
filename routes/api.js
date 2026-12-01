import { usuarioDeRequest, exigirRol, ApiError } from "../middleware/auth.js";
import * as auth from "../services/auth.js";
import * as prof from "../services/profesor.js";
import * as est from "../services/estudiante.js";
import * as dir from "../services/director.js";
import * as pdf from "../services/pdf.js";
import { revisarBloqueo, registrarFallo, limpiarFallos } from "../middleware/limiter.js";

const PUB = null; // sin login
const PROF = ["admin", "director"]; // profesor y director
const DIR = ["director"];
const TODOS = ["admin", "director", "estudiante"];

// acción -> [roles permitidos, función(parámetros, usuario)]
const ACCIONES = {
  // --- login (público) ---
  login_auto: [PUB, (p) => auth.loginAuto(p)], // profesor, director o alumno (con límite de intentos)
  cambiar_clave: [TODOS, auth.cambiarClave],

  // --- profesor (y director) ---
  get_config: [PROF, prof.getConfig],
  get_alumnos: [PROF, (p) => prof.getAlumnos(p)],
  get_alumnos_por_salon: [PROF, () => prof.getAlumnosPorSalon()],
  get_notas_bim: [PROF, prof.getNotasBim],
  get_informe: [PROF, (p) => prof.getInforme(p)],
  guardar_notas: [PROF, prof.guardarNotas],
  editar_nota: [PROF, prof.editarNota],
  agregar_alumno: [PROF, (p) => prof.agregarAlumno(p)],
  get_asistencia_dia: [PROF, (p) => prof.getAsistenciaDia(p)],
  guardar_asistencia: [PROF, (p) => prof.guardarAsistencia(p)],

  // --- estudiante (solo ve lo suyo) ---
  get_notas: [TODOS, est.getNotas],
  get_asist: [TODOS, est.getAsist],
  get_todo: [TODOS, est.getTodo],

  // --- director ---
  dir_bimestres: [DIR, () => dir.dirBimestres()],
  set_bimestre: [DIR, (p) => dir.setBimestre(p)],
  dir_aulas: [DIR, () => dir.dirAulas()],
  dir_profesores: [DIR, () => dir.dirProfesores()],
  dir_cursos: [DIR, () => dir.dirCursos()],
  dir_guardar_curso: [DIR, (p) => dir.dirGuardarCurso(p)],
  dir_prof_curso: [DIR, (p) => dir.dirProfCurso(p)],
  dir_agregar_profesor: [DIR, (p) => dir.dirAgregarProfesor(p)],
  dir_resumen: [DIR, () => dir.dirResumen()],
  dir_promedios: [DIR, () => dir.dirPromedios()],

  // --- PDF ---
  pdf_informe: [TODOS, pdf.pdfInforme],
  pdf_registro: [PROF, (p) => pdf.pdfRegistro(p)],
  pdf_asistencia: [PROF, (p, u) => pdf.pdfAsistencia(p, u, (x) => prof.getAsistenciaDia(x))],
};

export default async function api(req, res) {
  const p = { ...req.query, ...(req.body || {}) };
  try {
    const entrada = ACCIONES[p.action];
    if (!entrada) throw new ApiError("Acción no válida: " + p.action, 400);
    const [roles, fn] = entrada;
    let user = null;
    // Límite de intentos solo para el login: 5 fallos por usuario / 40 por IP -> bloqueo 15 min
    const esLogin = p.action === "login_auto";
    const kUser = `u|${req.ip}|${String(p.usuario ?? "").toLowerCase()}`;
    const kIp = `ip|${req.ip}`;
    if (esLogin) revisarBloqueo(kUser, kIp);
    if (roles) {
      user = usuarioDeRequest(req);
      exigirRol(user, roles);
    }
    let r;
    try {
      r = await fn(p, user);
    } catch (err) {
      if (esLogin && err instanceof ApiError && err.message === auth.MAL) {
        registrarFallo(kUser, 5);
        registrarFallo(kIp, 40);
      }
      throw err;
    }
    if (esLogin) limpiarFallos(kUser);
    if (r && r.pdf) {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${r.nombre}"`);
      res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
      return res.send(r.pdf);
    }
    res.json({ ok: true, ...r });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    if (!(e instanceof ApiError)) console.error(e);
    res.status(status === 200 ? 200 : status).json({ ok: false, error: e instanceof ApiError ? e.message : "Error del servidor: " + e.message });
  }
}
