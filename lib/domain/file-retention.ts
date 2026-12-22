// Срок хранения файлов из переписки (решение руководства, 2026-11-03): видео — 55 дней, как в amoCRM, остальные
// файлы — 90 дней. Файлы, прикреплённые к сделке сотрудниками, не удаляются. Подробнее — миграция 20261103000100.
export const CHAT_VIDEO_RETENTION_DAYS = 55;
export const CHAT_FILE_RETENTION_DAYS = 90;

export const PURGED_MEDIA_TEXT = `Файл удалён: срок хранения истёк (видео — ${CHAT_VIDEO_RETENTION_DAYS} дней, остальные файлы — ${CHAT_FILE_RETENTION_DAYS})`;
