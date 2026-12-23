-- Motivo: invitar a una persona sin cuenta al vincular una entidad. Si el email
-- no tiene cuenta, quien crea o vincula la entidad puede dejar una invitación
-- pendiente y compartir un link con un token. El vínculo se activa cuando esa
-- persona inicia sesión con ese email verificado.
--
-- * entity_invitations: una fila por invitación. Solo se guarda el hash sha256
--   del token, nunca el token. Vence a los 90 días de creada (o de reenviada).
--   El email solo es obligatorio mientras está PENDING: al aceptarse o
--   cancelarse se borra, y la API elimina las canceladas y las vencidas.
-- * entity_invitations_one_pending: una sola invitación PENDING por entidad.
-- * entity_invitations_pending_email: búsqueda de pendientes por email al
--   iniciar sesión.
--
-- Ejecutar manualmente contra la base real antes de desplegar la API.

CREATE TABLE IF NOT EXISTS public.entity_invitations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    entity_id bigint NOT NULL REFERENCES public.financial_entities(id) ON DELETE CASCADE,
    inviter_id bigint NOT NULL REFERENCES public.users(id),
    email text CHECK (email = lower(email)),
    token_hash text NOT NULL UNIQUE,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'CANCELLED')),
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    expires_at timestamp with time zone NOT NULL DEFAULT (now() + interval '90 days'),
    accepted_user_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
    accepted_at timestamp with time zone,
    CONSTRAINT entity_invitations_pending_email_check CHECK (status <> 'PENDING' OR email IS NOT NULL)
);

ALTER TABLE public.entity_invitations ALTER COLUMN email DROP NOT NULL;

ALTER TABLE public.entity_invitations DROP CONSTRAINT IF EXISTS entity_invitations_pending_email_check;
ALTER TABLE public.entity_invitations
    ADD CONSTRAINT entity_invitations_pending_email_check CHECK (status <> 'PENDING' OR email IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS entity_invitations_one_pending
    ON public.entity_invitations (entity_id)
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS entity_invitations_pending_email
    ON public.entity_invitations (lower(email))
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS entity_invitations_inviter
    ON public.entity_invitations (inviter_id);

ALTER TABLE public.entity_invitations ENABLE ROW LEVEL SECURITY;
