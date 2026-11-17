export type ParsedCoordinate = { latitude: number; longitude: number };

const number = String.raw`[+-]?\d+(?:\.\d+)?`;
// degrees, optional minutes, optional seconds, optional hemisphere letter
const component = String.raw`(${number})\s*(?:°|d|deg)?\s*(?:(\d+(?:\.\d+)?)\s*(?:'|′|m|min)\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|″|''|s|sec)\s*)?([NSEW])?`;
const pattern = new RegExp(String.raw`^\s*${component}\s*(?:[,;/]|\s)\s*${component}\s*$`, "i");

function toDecimal(degrees: string, minutes: string | undefined, seconds: string | undefined, hemisphere: string | undefined) {
  const sign = degrees.startsWith("-") ? -1 : 1;
  let value = Math.abs(Number(degrees)) + (minutes ? Number(minutes) / 60 : 0) + (seconds ? Number(seconds) / 3600 : 0);
  value *= sign;
  if (hemisphere && /[SW]/i.test(hemisphere)) value = -Math.abs(value);
  return value;
}

/**
 * Parses "6.69, 3.59", "6.69N 3.59E" or "6°41'24\"N 3°35'24\"E".
 * Values are read as latitude then longitude unless hemisphere letters say otherwise.
 */
export function parseCoordinates(input: string): ParsedCoordinate | null {
  const match = pattern.exec(input.trim());
  if (!match) return null;
  const first = { value: toDecimal(match[1], match[2], match[3], match[4]), hemisphere: match[4]?.toUpperCase() };
  const second = { value: toDecimal(match[5], match[6], match[7], match[8]), hemisphere: match[8]?.toUpperCase() };

  let latitude = first.value;
  let longitude = second.value;
  const firstIsLongitude = first.hemisphere === "E" || first.hemisphere === "W";
  const secondIsLatitude = second.hemisphere === "N" || second.hemisphere === "S";
  if (firstIsLongitude || secondIsLatitude) {
    latitude = second.value;
    longitude = first.value;
  }

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

/** Geodesic length of a GeoJSON-style [longitude, latitude] line in meters. */
export function lineLengthMeters(coordinates: [number, number][]): number {
  const toRad = Math.PI / 180;
  let total = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    const [lonA, latA] = coordinates[index - 1];
    const [lonB, latB] = coordinates[index];
    const dLat = (latB - latA) * toRad;
    const dLon = (lonB - lonA) * toRad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(latA * toRad) * Math.cos(latB * toRad) * Math.sin(dLon / 2) ** 2;
    total += 2 * 6_371_000 * Math.asin(Math.sqrt(h));
  }
  return total;
}
