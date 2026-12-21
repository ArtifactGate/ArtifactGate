import { Input } from '@/components/ui/input';
import { Field } from '../page';

export const PASSWORD_HINT = 'At least 12 characters. A few unrelated words work well.';

/** New password + confirmation, named `password` / `confirm` (see confirmedPassword in actions.ts). */
export function NewPasswordFields({ idPrefix, label = 'New password' }: { idPrefix: string; label?: string }) {
  return (
    <>
      <Field label={label} htmlFor={`${idPrefix}-password`} hint={PASSWORD_HINT}>
        <Input id={`${idPrefix}-password`} type="password" name="password" required minLength={12} maxLength={128} autoComplete="new-password" />
      </Field>
      <Field label="Confirm password" htmlFor={`${idPrefix}-confirm`}>
        <Input id={`${idPrefix}-confirm`} type="password" name="confirm" required minLength={12} maxLength={128} autoComplete="new-password" />
      </Field>
    </>
  );
}
