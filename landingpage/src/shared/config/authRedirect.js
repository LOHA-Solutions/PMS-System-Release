// Resolve next against a fixed origin before allowing a PMS path. Never accept
// an absolute URL, backslash or a path that normalizes outside the PMS routes.
const hasUnsafeCharacters = (value) =>
  [...value].some(
    (character) => character === '\\' || character.charCodeAt(0) <= 32,
  );

export function loginDestination(user, requested) {
  const home = ['SYSTEM_MANAGER', 'SUPER_ADMIN'].includes(user?.globalRole)
    ? '/manager/dashboard'
    : '/id';
  if (
    typeof requested !== 'string' ||
    !requested.startsWith('/') ||
    hasUnsafeCharacters(requested)
  )
    return home;
  let target;
  let pathname;
  try {
    target = new URL(requested, 'https://pms.invalid');
    pathname = decodeURIComponent(target.pathname);
  } catch {
    return home;
  }
  if (
    target.origin !== 'https://pms.invalid' ||
    /%(2f|5c)/i.test(target.pathname) ||
    hasUnsafeCharacters(pathname) ||
    !/^\/(id|manager)(\/|$)/.test(pathname) ||
    /^\/id\/login(\/|$)/i.test(pathname)
  )
    return home;
  return target.pathname + target.search + target.hash;
}
