import { handleError, badRequest } from "../utils/errors.js";

export class DashboardController {
  constructor(dashboardService) {
    this.dashboardService = dashboardService;
  }

  home = async (req, res) => {
    try {
      const { userId } = req.session;
      const entityId = req.query?.entity_id;
      if (entityId !== undefined && !/^\d+$/.test(String(entityId))) {
        return badRequest(res, "entity_id debe ser un entero positivo");
      }

      const response = await this.dashboardService.getHomeData(
        userId,
        entityId === undefined ? null : Number(entityId),
      );

      res.json({
        message: "Datos del dashboard obtenidos con éxito",
        data: response
      });
    } catch (err) {
      return handleError(res, err);
    }
  }

}
