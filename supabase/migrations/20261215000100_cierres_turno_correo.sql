-- Correo del cierre de turno al administrador (Edge Function `enviar-correo-cierre`, vía Resend).
--
-- organizaciones.email_cierres: correos que reciben cada cierre, separados por coma. Si está vacío, la función usa el
-- correo de los usuarios con rol admin de la organización.
-- cierres_turno.correo_enviado_at: la función lo marca al enviar, para que un reintento no duplique el correo.
ALTER TABLE public.organizaciones
  ADD COLUMN IF NOT EXISTS email_cierres text;

ALTER TABLE public.cierres_turno
  ADD COLUMN IF NOT EXISTS correo_enviado_at timestamptz;
