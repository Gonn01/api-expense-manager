-- Motivo: planes Gratis y Pago (RF-PLN). users.plan es el enum user_plan y todo
-- usuario empieza en PAGO, sin límites. GRATIS no vence y aplica los límites de
-- utils/planes.js (entidades, gastos activos, categorías propias, personas
-- vinculadas, meses de historial de cierres y restauración de eliminados). El
-- cambio de plan se hace a mano con scripts/set-plan.js, sin cobro integrado.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API. Si la base
-- ya tenía users.plan como TEXT (versión anterior de esta migración), la convierte
-- al enum conservando el plan de cada usuario.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_plan') THEN
        CREATE TYPE public.user_plan AS ENUM ('GRATIS', 'PAGO');
    END IF;
END $$;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_plan_check;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'plan' AND data_type = 'text'
    ) THEN
        ALTER TABLE users ALTER COLUMN plan DROP DEFAULT;
        ALTER TABLE users ALTER COLUMN plan TYPE public.user_plan USING plan::public.user_plan;
    END IF;
END $$;

ALTER TABLE users ADD COLUMN IF NOT EXISTS plan public.user_plan NOT NULL DEFAULT 'PAGO';
ALTER TABLE users ALTER COLUMN plan SET DEFAULT 'PAGO';
