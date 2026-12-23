import express from "express";
import { makeEntidadesFinancierasController } from "../factories/entidades-financieras.factory.js";
import { makeInvitacionesController } from "../factories/invitaciones.factory.js";

const router = express.Router();

const controller = makeEntidadesFinancierasController();
const invitaciones = makeInvitacionesController();

router.get("/", controller.listar);
router.get("/:id", controller.obtenerPorId);
router.get("/:id/gastos", controller.listarGastos);
router.get("/:id/movements", controller.listarMovements);
router.post("/", controller.crear);
router.delete("/:id", controller.eliminar);
router.put("/:id", controller.actualizar);
router.put("/:id/restaurar", controller.restaurar);
router.put("/:id/favorito", controller.favorito);
router.put("/:id/alias-mercado-pago", controller.actualizarAliasMercadoPago);
router.put("/:id/vincular-usuario", controller.vincularUsuario);
router.delete("/:id/vincular-usuario", controller.desvincularUsuario);
router.post("/:id/invitacion", invitaciones.invitar);
router.post("/:id/invitacion/reenviar", invitaciones.reenviar);
router.delete("/:id/invitacion", invitaciones.cancelar);

export default router;
