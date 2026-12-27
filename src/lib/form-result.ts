// Resultado padrão de uma server action usada com useActionState. A UI usa
// `ok` para decidir entre aviso de sucesso ou de erro, e `message` como texto
// do aviso. `idle` é o estado inicial, antes de qualquer envio.
export type FormResult = {
  ok: boolean;
  message: string;
  idle?: boolean;
};

export const idleResult: FormResult = { ok: false, message: "", idle: true };

export function okResult(message: string): FormResult {
  return { ok: true, message };
}

export function errResult(message: string): FormResult {
  return { ok: false, message };
}
