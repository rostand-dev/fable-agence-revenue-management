/** Date décalée de `ms` millisecondes par rapport à maintenant (tests). */
export const isoNowShift = (ms: number): Date => new Date(Date.now() + ms);
