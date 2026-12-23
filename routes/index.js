import express from "express";
import authRoutes from "./auth.routes.js";
import healthRoutes from "./health.routes.js";
import userRoutes from "./user.routes.js";
import entidadesFinancierasRoutes from "./entidades-financieras.routes.js";
import dashboardRoutes from "./dashboard.routes.js";
import gastosRoutes from "./gastos.routes.js";
import categoriasRoutes from "./categorias.routes.js";
import compartidosRoutes from "./compartidos.routes.js";
import notificacionesRoutes from "./notificaciones.routes.js";
import settlementRoutes from "./settlement.routes.js";
import invitacionesRoutes from "./invitaciones.routes.js";
import { makeVerifyToken } from "../factories/verify-token.factory.js";

const router = express.Router();

router.use("/health", healthRoutes);
router.use("/auth", authRoutes);
router.use("/invitaciones", invitacionesRoutes);
router.use(makeVerifyToken());
router.use("/user", userRoutes);
router.use("/entidades-financieras", entidadesFinancierasRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/gastos", gastosRoutes);
router.use("/categorias", categoriasRoutes);
router.use("/notificaciones/pendientes", compartidosRoutes);
router.use("/notificaciones", notificacionesRoutes);
router.use("/settlement", settlementRoutes);

export default router;

