// Ссылки на карты для геолокации клиента. У 2ГИС порядок — долгота,широта (проверить на телефоне перед запуском).

export function mapsLinks(lat: number, lng: number): { google: string; twoGis: string } {
  const la = lat.toFixed(6);
  const lo = lng.toFixed(6);
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${la},${lo}`,
    twoGis: `https://2gis.kz/geo/${lo},${la}`,
  };
}

/** Ссылки на карты по адресу (когда точки нет): поиск в 2ГИС и Google Картах. */
export function mapsLinksForAddress(query: string): { google: string; twoGis: string } {
  const q = encodeURIComponent(query.trim());
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${q}`,
    twoGis: `https://2gis.kz/search/${q}`,
  };
}
