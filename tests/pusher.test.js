import { beforeEach, describe, expect, it, vi } from "vitest";

const { trigger, registrarNotificacion, sendPush, env } = vi.hoisted(() => ({
    trigger: vi.fn(),
    registrarNotificacion: vi.fn(),
    sendPush: vi.fn(),
    env: { PUSHER_APP_ID: "1", PUSHER_KEY: "clave", PUSHER_SECRET: "secreto", PUSHER_CLUSTER: "sa1" },
}));

vi.mock("pusher", () => ({
    default: class {
        trigger = trigger;
    },
}));
vi.mock("../db.js", () => ({ afterCommit: (fn) => fn() }));
vi.mock("../config/env.js", () => ({
    get PUSHER_APP_ID() {
        return env.PUSHER_APP_ID;
    },
    get PUSHER_KEY() {
        return env.PUSHER_KEY;
    },
    get PUSHER_SECRET() {
        return env.PUSHER_SECRET;
    },
    get PUSHER_CLUSTER() {
        return env.PUSHER_CLUSTER;
    },
}));
vi.mock("../factories/notification-delivery.factory.js", () => ({
    makeNotificationRecorder: () => registrarNotificacion,
    makePushSender: () => sendPush,
}));

const { triggerCompartidos } = await import("../utils/pusher.js");

const DATA = {
    gastoId: 10,
    entityId: 5,
    actorId: 2,
    actorName: "Ana",
    receiverName: "Beto",
    gastoName: "Alquiler",
    confirmedPayments: 1,
};

describe("triggerCompartidos", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        registrarNotificacion.mockResolvedValue({ id: 99 });
    });

    it("publica solo identificadores en el canal privado", async () => {
        await triggerCompartidos(7, "compartido.aprobado", DATA);

        expect(trigger).toHaveBeenCalledWith("private-notificaciones-7", "compartido.aprobado", {
            gastoId: 10,
            entityId: 5,
            actorId: 2,
        });
        expect(JSON.stringify(trigger.mock.calls)).not.toMatch(/Ana|Beto|Alquiler/);
    });

    it("avisa la notificación guardada con su id", async () => {
        await triggerCompartidos(7, "compartido.aprobado", DATA);

        expect(trigger).toHaveBeenCalledWith("private-notificaciones-7", "notificacion.nueva", { id: 99 });
    });

    it("sin credenciales guarda la notificación pero no publica", async () => {
        const appId = env.PUSHER_APP_ID;
        env.PUSHER_APP_ID = "";

        await triggerCompartidos(7, "compartido.aprobado", DATA);

        env.PUSHER_APP_ID = appId;
        expect(trigger).not.toHaveBeenCalled();
        expect(registrarNotificacion).toHaveBeenCalledOnce();
    });

    it("guarda la notificación con los datos completos", async () => {
        await triggerCompartidos(7, "compartido.aprobado", DATA);

        expect(registrarNotificacion).toHaveBeenCalledWith(7, "compartido.aprobado", DATA);
    });
});
