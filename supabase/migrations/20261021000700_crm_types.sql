-- Типы предметной области CRM.

create type public.stage_kind as enum ('open', 'won', 'lost');
create type public.deal_status as enum ('open', 'won', 'lost');
create type public.source_channel as enum (
  'whatsapp', 'whatsapp_ad', 'telegram', 'instagram', 'facebook', 'website', 'phone', 'walk_in', 'referral', 'amo_import', 'manual', 'other'
);
create type public.payment_kind as enum ('prepayment', 'balance', 'refund', 'reversal');
create type public.payment_method as enum ('cash', 'kaspi', 'card', 'bank_transfer', 'other');
create type public.task_status as enum ('open', 'done', 'cancelled');
create type public.task_kind as enum ('call', 'meeting', 'follow_up', 'other');
create type public.note_kind as enum ('note', 'system', 'call', 'sms', 'geo', 'attachment', 'import');
create type public.measurement_status as enum ('pending', 'scheduled', 'done', 'cancelled');
