import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = [];
const makeSql = (name) => ({
    name,
    unsafe: vi.fn(async (query) => {
        calls.push([name, query]);
        return [];
    }),
    savepoint: vi.fn(async (cb) => cb(makeSql(`${name}>savepoint`))),
});
const connection = {
    ...makeSql("pool"),
    begin: vi.fn(async (cb) => cb(makeSql("tx"))),
};
vi.mock("postgres", () => ({ default: () => connection }));

const { executeQuery, withTransaction, afterCommit, afterCommitInOrder } = await import("../db.js");

describe("db: transacciones", () => {
    beforeEach(() => {
        calls.length = 0;
        connection.begin.mockClear();
    });

    it("fuera de una transacción, las consultas van al pool", async () => {
        await executeQuery("SELECT 1");
        expect(calls).toEqual([["pool", "SELECT 1"]]);
    });

    it("dentro de withTransaction, todas las consultas usan la transacción", async () => {
        await withTransaction(async () => {
            await executeQuery("INSERT a");
            await Promise.all([executeQuery("INSERT b"), executeQuery("INSERT c")]);
        });

        expect(connection.begin).toHaveBeenCalledTimes(1);
        expect(calls.map(([sql]) => sql)).toEqual(["tx", "tx", "tx"]);
    });

    it("una transacción anidada se suma a la de afuera", async () => {
        await withTransaction(async () => {
            await withTransaction(() => executeQuery("INSERT a"));
        });

        expect(connection.begin).toHaveBeenCalledTimes(1);
        expect(calls).toEqual([["tx", "INSERT a"]]);
    });

    it("devuelve el resultado de la función y propaga sus errores", async () => {
        await expect(withTransaction(async () => 42)).resolves.toBe(42);
        await expect(withTransaction(async () => { throw new Error("falla"); })).rejects.toThrow("falla");
    });

    it("afterCommit corre después del commit, y no corre si hubo rollback", async () => {
        const efecto = vi.fn();

        await withTransaction(async () => {
            afterCommit(efecto);
            expect(efecto).not.toHaveBeenCalled();
        });
        expect(efecto).toHaveBeenCalledTimes(1);

        efecto.mockClear();
        await expect(
            withTransaction(async () => {
                afterCommit(efecto);
                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");
        expect(efecto).not.toHaveBeenCalled();
    });

    it("afterCommit fuera de una transacción corre en el momento", async () => {
        const efecto = vi.fn();
        afterCommit(efecto);
        expect(efecto).toHaveBeenCalledTimes(1);
    });

    it("un afterCommit que falla no hace fallar la operación", async () => {
        await expect(
            withTransaction(async () => {
                afterCommit(() => { throw new Error("pusher caído"); });
                return "ok";
            }),
        ).resolves.toBe("ok");
    });

    it("withTransaction espera a que terminen los efectos antes de devolver", async () => {
        let terminado = false;

        await withTransaction(async () => {
            afterCommit(async () => {
                await new Promise((resolve) => setTimeout(resolve, 5));
                terminado = true;
            });
        });

        expect(terminado).toBe(true);
    });

    it("afterCommit fuera de una transacción devuelve una promesa que espera al efecto", async () => {
        let terminado = false;

        await afterCommit(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            terminado = true;
        });

        expect(terminado).toBe(true);
    });

    it("un efecto colgado no retiene la respuesta más de 5 segundos", async () => {
        vi.useFakeTimers();
        try {
            const resultado = withTransaction(async () => {
                afterCommit(() => new Promise(() => {}));
                return "ok";
            });

            await vi.advanceTimersByTimeAsync(5000);

            await expect(resultado).resolves.toBe("ok");
        } finally {
            vi.useRealTimers();
        }
    });

    it("afterCommitInOrder corre después del commit, uno detrás de otro y en el orden en que se pidieron", async () => {
        const orden = [];
        const efecto = (nombre, demora) => async () => {
            orden.push(`inicio ${nombre}`);
            await new Promise((resolve) => setTimeout(resolve, demora));
            orden.push(`fin ${nombre}`);
        };

        await withTransaction(async () => {
            afterCommitInOrder(efecto("a", 10));
            afterCommitInOrder(efecto("b", 1));
            expect(orden).toEqual([]);
        });

        expect(orden).toEqual(["inicio a", "fin a", "inicio b", "fin b"]);
    });

    it("afterCommitInOrder no corre si hubo rollback, y un efecto que falla no frena a los siguientes", async () => {
        const efecto = vi.fn();
        await expect(
            withTransaction(async () => {
                afterCommitInOrder(efecto);
                throw new Error("rollback");
            }),
        ).rejects.toThrow("rollback");
        expect(efecto).not.toHaveBeenCalled();

        await withTransaction(async () => {
            afterCommitInOrder(() => { throw new Error("falla"); });
            afterCommitInOrder(efecto);
        });
        expect(efecto).toHaveBeenCalledTimes(1);
    });

    it("afterCommitInOrder fuera de una transacción corre en el momento", async () => {
        const efecto = vi.fn();
        await afterCommitInOrder(efecto);
        expect(efecto).toHaveBeenCalledTimes(1);
    });
});
