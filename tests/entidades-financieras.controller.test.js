import { describe, it, expect, vi, beforeEach } from "vitest";
import { EntidadesFinancierasController } from "../controller/entidades-financieras.controller.js";
import { customError, ErrorCode } from "../utils/errors.js";

function makeRes() {
    const res = {};
    res.status = vi.fn().mockReturnValue(res);
    res.json = vi.fn().mockReturnValue(res);
    return res;
}

function makeReq(overrides = {}) {
    return { body: {}, params: {}, session: { userId: 1 }, ...overrides };
}

describe("EntidadesFinancierasController", () => {
    let service;
    let controller;

    beforeEach(() => {
        service = {
            listar: vi.fn(),
            obtenerPorId: vi.fn(),
            crear: vi.fn(),
            actualizar: vi.fn(),
            eliminar: vi.fn(),
            listarGastos: vi.fn(),
            listarMovements: vi.fn(),
            vincularUsuario: vi.fn(),
        };
        controller = new EntidadesFinancierasController(service);
    });

    describe("listar", () => {
        it("responde con el listado de entidades del usuario", async () => {
            const req = makeReq();
            const res = makeRes();
            const mockEntidades = [{ id: 1, name: "Banco Nación" }];
            service.listar.mockResolvedValue(mockEntidades);

            await controller.listar(req, res);

            expect(service.listar).toHaveBeenCalledWith(1);
            expect(res.json).toHaveBeenCalledWith({
                message: "Listado de entidades financieras",
                data: mockEntidades,
            });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq();
            const res = makeRes();
            service.listar.mockRejectedValue(new Error("DB error"));

            await controller.listar(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });

    describe("obtenerPorId", () => {
        it("responde con la entidad solicitada", async () => {
            const req = makeReq({ params: { id: "5" } });
            const res = makeRes();
            const mockEntidad = { id: 5, name: "Tarjeta Visa", gastos: [] };
            service.obtenerPorId.mockResolvedValue(mockEntidad);

            await controller.obtenerPorId(req, res);

            expect(service.obtenerPorId).toHaveBeenCalledWith("5", 1);
            expect(res.json).toHaveBeenCalledWith({
                message: "Entidad financiera obtenida con éxito",
                data: mockEntidad,
            });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "5" } });
            const res = makeRes();
            service.obtenerPorId.mockRejectedValue(new Error("Not found"));

            await controller.obtenerPorId(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("Error en el servidor") }));
        });
    });

    describe("crear", () => {
        it("responde 201 con la entidad creada", async () => {
            const req = makeReq({ body: { name: "Banco Galicia" } });
            const res = makeRes();
            const mockEntidad = { id: 10, name: "Banco Galicia" };
            service.crear.mockResolvedValue(mockEntidad);

            await controller.crear(req, res);

            expect(service.crear).toHaveBeenCalledWith("Banco Galicia", 1, null, { invitar: false });
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.json).toHaveBeenCalledWith({
                message: "Entidad financiera creada con éxito",
                data: mockEntidad,
            });
        });

        it("pasa el email recortado para crear y vincular en una sola operación", async () => {
            const req = makeReq({ body: { name: "Banco Galicia", email: "  beto@test.com " } });
            const res = makeRes();
            service.crear.mockResolvedValue({ id: 10, name: "Banco Galicia", linked_user_id: 2 });

            await controller.crear(req, res);

            expect(service.crear).toHaveBeenCalledWith("Banco Galicia", 1, "beto@test.com", { invitar: false });
            expect(res.status).toHaveBeenCalledWith(201);
        });

        it("trata un email vacío como crear sin vincular", async () => {
            const req = makeReq({ body: { name: "Banco Galicia", email: "   " } });
            const res = makeRes();
            service.crear.mockResolvedValue({ id: 10, name: "Banco Galicia" });

            await controller.crear(req, res);

            expect(service.crear).toHaveBeenCalledWith("Banco Galicia", 1, null, { invitar: false });
        });

        it("responde 400 si el email no es texto", async () => {
            const req = makeReq({ body: { name: "Banco Galicia", email: 123 } });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(service.crear).not.toHaveBeenCalled();
        });

        it.each(["juan", "juan@gmail"])("responde 400 VALIDATION_ERROR con el email mal escrito %s, aunque pida invitar", async (email) => {
            const req = makeReq({ body: { name: "Juan", email, invitar: true } });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({ code: ErrorCode.VALIDATION_ERROR, details: { field: "email" } }),
            );
            expect(service.crear).not.toHaveBeenCalled();
        });

        it("pasa invitar: true para crear la entidad con una invitación", async () => {
            const req = makeReq({ body: { name: "Banco Galicia", email: "nuevo@test.com", invitar: true } });
            const res = makeRes();
            service.crear.mockResolvedValue({ id: 10, invitation_url: "https://web/invitacion/abc" });

            await controller.crear(req, res);

            expect(service.crear).toHaveBeenCalledWith("Banco Galicia", 1, "nuevo@test.com", { invitar: true });
            expect(res.status).toHaveBeenCalledWith(201);
        });

        it("responde 400 si invitar no es booleano", async () => {
            const req = makeReq({ body: { name: "Banco Galicia", email: "nuevo@test.com", invitar: "si" } });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(service.crear).not.toHaveBeenCalled();
        });

        it("responde con el error del vínculo cuando no se puede vincular", async () => {
            const req = makeReq({ body: { name: "Banco Galicia", email: "beto@test.com" } });
            const res = makeRes();
            service.crear.mockRejectedValue(customError(ErrorCode.ENTITY_ALREADY_LINKED));

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: ErrorCode.ENTITY_ALREADY_LINKED }));
        });

        it("responde 400 cuando falta el campo name", async () => {
            const req = makeReq({ body: {} });
            const res = makeRes();

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: "Falta el campo 'name'", code: ErrorCode.VALIDATION_ERROR }));
            expect(service.crear).not.toHaveBeenCalled();
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ body: { name: "Banco X" } });
            const res = makeRes();
            service.crear.mockRejectedValue(new Error("DB error"));

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });

        it("responde 400 cuando la entidad ya existe", async () => {
            const req = makeReq({ body: { name: "Banco Galicia" } });
            const res = makeRes();
            service.crear.mockRejectedValue(customError(ErrorCode.ENTITY_ALREADY_EXISTS));

            await controller.crear(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({ error: "Ya existe esta entidad", code: ErrorCode.ENTITY_ALREADY_EXISTS }),
            );
        });
    });

    describe("vincularUsuario", () => {
        it("responde 400 VALIDATION_ERROR con un email mal escrito, sin buscar al usuario", async () => {
            const req = makeReq({ params: { id: "10" }, body: { email: "juan@gmail" } });
            const res = makeRes();

            await controller.vincularUsuario(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({ code: ErrorCode.VALIDATION_ERROR, details: { field: "email" } }),
            );
            expect(service.vincularUsuario).not.toHaveBeenCalled();
        });

        it("con un email válido vincula", async () => {
            const req = makeReq({ params: { id: "10" }, body: { email: "beto@test.com" } });
            const res = makeRes();
            service.vincularUsuario.mockResolvedValue({ id: 10, linked_user_id: 2 });

            await controller.vincularUsuario(req, res);

            expect(service.vincularUsuario).toHaveBeenCalledWith("10", 1, "beto@test.com");
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 10, linked_user_id: 2 } }));
        });
    });

    describe("listarGastos", () => {
        it("pasa al servicio la pestaña, el cursor y los filtros ya validados", async () => {
            const req = makeReq({
                params: { id: "5" },
                query: {
                    estado: "activos",
                    limit: "10",
                    after: "40",
                    q: "  luz ",
                    currency: "usd",
                    type: "egreso",
                    fixed: "false",
                    created_from: "2026-03-20T03:00:00.000Z",
                    created_to: "2026-03-01T03:00:00.000Z",
                },
            });
            const res = makeRes();
            service.listarGastos.mockResolvedValue({ items: [], next_after: null });

            await controller.listarGastos(req, res);

            expect(service.listarGastos).toHaveBeenCalledWith("5", 1, {
                estado: "activos",
                limit: 10,
                after: 40,
                filters: {
                    query: "luz",
                    currency: "USD",
                    type: "EGRESO",
                    fixed: false,
                    from: new Date("2026-03-01T03:00:00.000Z"),
                    to: new Date("2026-03-20T03:00:00.000Z"),
                },
            });
        });

        it("sin estado pide las primeras páginas de todos los estados", async () => {
            const res = makeRes();
            service.listarGastos.mockResolvedValue({});

            await controller.listarGastos(makeReq({ params: { id: "5" }, query: { q: "luz" } }), res);

            expect(service.listarGastos).toHaveBeenCalledWith("5", 1, expect.objectContaining({ estado: null, after: null }));
        });

        const invalidos = {
            "after sin estado": { after: "4" },
            "estado desconocido": { estado: "archivados" },
            "limit no numérico": { estado: "activos", limit: "abc" },
            "after cero": { estado: "activos", after: "0" },
            "moneda inválida": { estado: "activos", currency: "XXX" },
            "tipo inválido": { estado: "activos", type: "OTRO" },
            "fixed inválido": { estado: "activos", fixed: "si" },
            "fecha inválida": { estado: "activos", created_from: "ayer" },
        };

        for (const [caso, query] of Object.entries(invalidos)) {
            it(`responde 400 con ${caso}`, async () => {
                const res = makeRes();

                await controller.listarGastos(makeReq({ params: { id: "5" }, query }), res);

                expect(res.status).toHaveBeenCalledWith(400);
                expect(service.listarGastos).not.toHaveBeenCalled();
            });
        }
    });

    describe("listarMovements", () => {
        it("pasa el cursor y el rango de fechas", async () => {
            const req = makeReq({ params: { id: "5" }, query: { limit: "5", before: "9", from: "2026-03-01T03:00:00Z" } });
            const res = makeRes();
            service.listarMovements.mockResolvedValue({ items: [], next_before: null });

            await controller.listarMovements(req, res);

            expect(service.listarMovements).toHaveBeenCalledWith("5", 1, {
                limit: 5,
                before: 9,
                from: new Date("2026-03-01T03:00:00Z"),
                to: null,
            });
        });

        it("responde 400 con un cursor inválido", async () => {
            const res = makeRes();

            await controller.listarMovements(makeReq({ params: { id: "5" }, query: { before: "-1" } }), res);

            expect(res.status).toHaveBeenCalledWith(400);
        });
    });

    describe("actualizar", () => {
        it("responde con la entidad actualizada, sin el historial", async () => {
            const req = makeReq({ params: { id: "5" }, body: { name: "Nuevo Nombre" } });
            const res = makeRes();
            const mockEntidad = { id: 5, name: "Nuevo Nombre" };
            service.actualizar.mockResolvedValue(mockEntidad);

            await controller.actualizar(req, res);

            expect(service.actualizar).toHaveBeenCalledWith("5", "Nuevo Nombre", 1);
            expect(res.json).toHaveBeenCalledWith({
                message: "Entidad financiera actualizada con éxito",
                data: mockEntidad,
            });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "5" }, body: { name: "Nuevo Nombre" } });
            const res = makeRes();
            service.actualizar.mockRejectedValue(new Error("DB error"));

            await controller.actualizar(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });

        it("responde 400 cuando ya existe otra entidad con ese nombre", async () => {
            const req = makeReq({ params: { id: "5" }, body: { name: "Nombre Repetido" } });
            const res = makeRes();
            service.actualizar.mockRejectedValue(customError(ErrorCode.ENTITY_ALREADY_EXISTS));

            await controller.actualizar(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({ error: "Ya existe esta entidad", code: ErrorCode.ENTITY_ALREADY_EXISTS }),
            );
        });

        it("responde 404 cuando la entidad no existe", async () => {
            const req = makeReq({ params: { id: "5" }, body: { name: "Nuevo Nombre" } });
            const res = makeRes();
            service.actualizar.mockRejectedValue(customError(ErrorCode.ENTITY_NOT_FOUND));

            await controller.actualizar(req, res);

            expect(res.status).toHaveBeenCalledWith(404);
            expect(res.json).toHaveBeenCalledWith(
                expect.objectContaining({ error: "Entidad no encontrada", code: ErrorCode.ENTITY_NOT_FOUND }),
            );
        });
    });

    describe("eliminar", () => {
        it("responde con confirmación al eliminar la entidad", async () => {
            const req = makeReq({ params: { id: "5" } });
            const res = makeRes();
            const mockResult = { id: 5, deleted: true };
            service.eliminar.mockResolvedValue(mockResult);

            await controller.eliminar(req, res);

            expect(service.eliminar).toHaveBeenCalledWith("5", 1);
            expect(res.json).toHaveBeenCalledWith({
                message: "Entidad financiera eliminada con éxito",
                data: mockResult,
            });
        });

        it("responde 500 cuando el servicio lanza un error", async () => {
            const req = makeReq({ params: { id: "5" } });
            const res = makeRes();
            service.eliminar.mockRejectedValue(new Error("DB error"));

            await controller.eliminar(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({ error: "Error en el servidor" });
        });
    });
});
