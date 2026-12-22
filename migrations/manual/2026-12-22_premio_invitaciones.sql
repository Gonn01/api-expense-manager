-- Motivo: premio por invitaciones (RF-PLN). Cada 3 invitaciones efectivas
-- (aceptadas por una cuenta creada después de la invitación, cada persona una
-- sola vez por quien invitó) quien invitó gana 1 mes de plan pago gratis, sin
-- tope.
--
-- * plan_bonus_until: hasta cuándo un usuario con plan GRATIS usa el plan pago
--   por premio. Nulo si nunca tuvo premio. Los usuarios existentes no cambian.
-- * referral_months_granted: meses ya otorgados por invitaciones, para no dar
--   dos veces el mismo mes.
-- * plan_bonus_months_banked: meses ganados mientras el usuario tenía plan
--   PAGO. Quedan guardados y se convierten en fecha (plan_bonus_until) cuando
--   scripts/set-plan.js lo pasa a GRATIS.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API. Se puede
-- correr más de una vez.

ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_bonus_until timestamptz NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_months_granted int NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_bonus_months_banked int NOT NULL DEFAULT 0;
