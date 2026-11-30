/**
 * A rule that spans several fields (a region that does not exist in the chosen country, a duration
 * too long for the loan type…), found after the schema has parsed the input. The HTTP handler turns
 * it into a 400 that names the field, like a schema error.
 */
export class InputError extends Error {
  constructor(
    readonly field: string,
    /** the message without the field name */
    readonly reason: string,
  ) {
    super(`${field}: ${reason}`);
  }
}
