-- Encrypted copies of admin-assigned staff passwords.
-- Plaintext is never stored. Only the service role (admin-users Edge Function)
-- can read or write this table: RLS is on and there are no policies for
-- anon or authenticated.

create table if not exists public.admin_user_credentials (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ciphertext text not null,
  iv text not null,
  updated_at timestamptz not null default now()
);

comment on table public.admin_user_credentials is
  'AES-256-GCM ciphertext of admin-assigned passwords. Service role only.';
comment on column public.admin_user_credentials.ciphertext is
  'Base64 AES-GCM ciphertext, including the authentication tag.';
comment on column public.admin_user_credentials.iv is
  'Base64 12-byte AES-GCM IV.';

alter table public.admin_user_credentials enable row level security;

revoke all on table public.admin_user_credentials from public, anon, authenticated;
grant all on table public.admin_user_credentials to service_role;
