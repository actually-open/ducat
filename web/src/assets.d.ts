/** Images are imported as the address Vite gives the built file. */
declare module '*.jpg' {
  const src: string;
  export default src;
}
