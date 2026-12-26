// Native builds already contain every page.
export function usePageIntent(_current: string | undefined) {
  return (_route: string) => ({});
}
