export class DashboardService {
    constructor({ dashboardRepository }) {
        this.dashboardRepository = dashboardRepository;
    }

    async getHomeData(userId, entityId = null) {
        return await this.dashboardRepository.getHomeData(userId, entityId);
    }
}
