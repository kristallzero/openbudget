import { zodResolver } from "@hookform/resolvers/zod";
import { Button, Paper, Stack, TextField, Typography } from "@mui/material";
import { useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { updateAccount } from "../../api/client";
import type { Account } from "../../api/client";

const schema = z.object({
  email: z.email("Enter a valid email address."),
  current_password: z.string().max(128).optional(),
  new_password: z.string().max(128).optional(),
}).superRefine((values, context) => {
  if (values.new_password) {
    if (values.new_password.length < 8 || !/[A-Za-z]/.test(values.new_password) || !/[0-9]/.test(values.new_password)) {
      context.addIssue({ code: "custom", path: ["new_password"], message: "Use 8–128 characters with letters and digits." });
    }
    if (!values.current_password) {
      context.addIssue({ code: "custom", path: ["current_password"], message: "Enter your current password." });
    }
  }
});
type FormValues = z.infer<typeof schema>;

export function AccountSettings({ account, onAccountChange }: { account: Account; onAccountChange: (account: Account) => void }) {
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { email: account.email, current_password: "", new_password: "" } });
  const update = useMutation({
    mutationFn: (values: FormValues) => updateAccount({
      email: values.email,
      ...(values.new_password ? { current_password: values.current_password, new_password: values.new_password } : {}),
    }),
    onSuccess: (next) => {
      onAccountChange(next);
      form.reset({ email: next.email, current_password: "", new_password: "" });
    },
  });

  return (
    <Paper component="form" sx={{ p: 3, maxWidth: 620 }} onSubmit={form.handleSubmit((values) => update.mutate(values))} noValidate>
      <Stack spacing={2}>
        <Typography variant="h6">Account settings</Typography>
        <TextField label="Email" type="email" autoComplete="email" error={Boolean(form.formState.errors.email)} helperText={form.formState.errors.email?.message} {...form.register("email")} />
        <TextField label="Current password" type="password" autoComplete="current-password" error={Boolean(form.formState.errors.current_password)} helperText={form.formState.errors.current_password?.message} {...form.register("current_password")} />
        <TextField label="New password (optional)" type="password" autoComplete="new-password" error={Boolean(form.formState.errors.new_password)} helperText={form.formState.errors.new_password?.message ?? "8–128 characters with letters and digits."} {...form.register("new_password")} />
        {update.isSuccess && <Typography role="status" color="success.main">Account settings saved.</Typography>}
        {update.error && <Typography role="alert" color="error">{update.error.message}</Typography>}
        <Button variant="outlined" type="submit" disabled={update.isPending}>Save account settings</Button>
      </Stack>
    </Paper>
  );
}
