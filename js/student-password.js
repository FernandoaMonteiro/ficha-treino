export const passwordLengthMessage = 'A senha deve ter entre 8 e 12 caracteres.';
export const passwordMismatchMessage = 'As senhas não coincidem.';

export function validStudentPassword(password) {
  if (typeof password !== 'string') return false;
  const length = [...password].length;
  return length >= 8 && length <= 12;
}
