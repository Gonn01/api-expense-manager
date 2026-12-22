import express from "express";
import { makeInvitacionesController } from "../factories/invitaciones.factory.js";

const router = express.Router();

const controller = makeInvitacionesController();

router.get("/:token", controller.verPorToken);

export default router;
