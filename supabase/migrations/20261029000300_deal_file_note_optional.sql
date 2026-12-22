-- Подпись к файлу сделки — по желанию: сотрудники часто добавляют фото пачкой, и подписывать каждое не нужно.
-- Пустая подпись хранится как null (не пустая строка), чтобы «нет подписи» было одним значением.
alter table public.deal_files alter column note drop not null;
alter table public.deal_files drop constraint deal_files_note_check;
alter table public.deal_files add constraint deal_files_note_check
  check (note is null or char_length(btrim(note)) between 1 and 500);
