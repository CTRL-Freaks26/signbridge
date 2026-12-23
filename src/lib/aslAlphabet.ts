/** Characters the avatar can fingerspell: A-Z and 0-9. */
export const isSignable = (char: string): boolean => /^[A-Z0-9]$/i.test(char);
