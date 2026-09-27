import { zodResolver } from "@hookform/resolvers/zod";
import { Box, Button, MenuItem, Paper, Stack, TextField, Typography } from "@mui/material";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { useEffect } from "react";
import { z } from "zod";

import { createRecord, deleteRecord } from "../../api/client";
import type { Category, RecordItem, RecordType } from "../../api/client";
import { flattenCategories, formatMoney, todayLocal } from "./helpers";

const schema = z.object({
  category_id: z.number({ error: "Choose a category." }).positive("Choose a category."),
  amount: z.number().positive("Amount must be positive.").max(999999999999.99),
  occurred_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date."),
  description: z.string().max(128).optional(),
});
type FormValues = z.infer<typeof schema>;

export function RecordManager({ categories, records, recordType }: { categories: Category[]; records: RecordItem[]; recordType: RecordType }) {
  const queryClient = useQueryClient();
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { category_id: undefined, amount: undefined, occurred_on: todayLocal(), description: "" } });
  const { resetField } = form;
  useEffect(() => { resetField("category_id"); }, [recordType, resetField]);
  const refreshData = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ["records", recordType] }),
    queryClient.invalidateQueries({ queryKey: ["breakdown", recordType] }),
    queryClient.invalidateQueries({ queryKey: ["series"] }),
  ]);
  const create = useMutation({
    mutationFn: createRecord,
    onSuccess: () => {
      form.reset({ category_id: form.getValues("category_id"), amount: undefined, occurred_on: todayLocal(), description: "" });
      void refreshData();
    },
  });
  const remove = useMutation({ mutationFn: deleteRecord, onSuccess: () => void refreshData() });
  const options = flattenCategories(categories);
  const error = create.error ?? remove.error;

  return (
    <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0, 1fr)", md: "minmax(320px, 400px) minmax(0, 1fr)" }, alignItems: "start", gap: 3 }}>
      <Paper component="form" sx={{ p: 3 }} onSubmit={form.handleSubmit((values) => create.mutate(values))} noValidate>
        <Stack spacing={2}>
          <Typography variant="h6">Add record</Typography>
          <Controller name="category_id" control={form.control} render={({ field }) => (
            <TextField select label="Category" value={options.some(({ category }) => category.id === field.value) ? field.value : ""} name={field.name} inputRef={field.ref} onBlur={field.onBlur} onChange={(event) => field.onChange(event.target.value === "" ? undefined : Number(event.target.value))} error={Boolean(form.formState.errors.category_id)} helperText={form.formState.errors.category_id?.message}>
              {options.map(({ category, depth }) => <MenuItem key={category.id} value={category.id}>{"— ".repeat(depth)}{category.name}</MenuItem>)}
            </TextField>
          )} />
          <Controller name="amount" control={form.control} render={({ field }) => (
            <TextField
              label="Amount"
              type="number"
              name={field.name}
              inputRef={field.ref}
              value={field.value ?? ""}
              onBlur={field.onBlur}
              onChange={(event) => field.onChange(event.target.value === "" ? undefined : Number(event.target.value))}
              slotProps={{ htmlInput: { step: "0.01", min: "0.01" } }}
              sx={{
                "& input[type=number]": { MozAppearance: "textfield" },
                "& input[type=number]::-webkit-inner-spin-button, & input[type=number]::-webkit-outer-spin-button": {
                  WebkitAppearance: "none",
                  margin: 0,
                },
              }}
              error={Boolean(form.formState.errors.amount)}
              helperText={form.formState.errors.amount?.message}
            />
          )} />
          <TextField label="Date" type="date" slotProps={{ inputLabel: { shrink: true } }} error={Boolean(form.formState.errors.occurred_on)} helperText={form.formState.errors.occurred_on?.message} {...form.register("occurred_on")} />
          <Controller name="description" control={form.control} render={({ field }) => (
            <TextField label="Description" name={field.name} inputRef={field.ref} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} slotProps={{ htmlInput: { maxLength: 128 } }} error={Boolean(form.formState.errors.description)} helperText={form.formState.errors.description?.message} />
          )} />
          {error && <Typography role="alert" color="error">{error.message}</Typography>}
          <Button type="submit" variant="contained" disabled={create.isPending || options.length === 0}>Save record</Button>
        </Stack>
      </Paper>
      <Paper sx={{ p: 3, minWidth: 0 }}>
        <Typography variant="h6" mb={1}>Recent {recordType}</Typography>
        {records.length === 0 && <Typography color="text.secondary">No records yet.</Typography>}
        <Stack spacing={1}>
          {records.map((record) => (
            <Paper key={record.id} variant="outlined" sx={{ p: 2 }}>
              <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
                <Typography sx={{ minWidth: 0, overflowWrap: "anywhere" }}>{record.category.name} — {formatMoney(record.amount)}</Typography>
                <Button size="small" color="error" onClick={() => remove.mutate(record.id)} disabled={remove.isPending} sx={{ flexShrink: 0 }}>Delete</Button>
              </Stack>
              <Typography variant="body2" color="text.secondary">{record.occurred_on}{record.description ? ` · ${record.description}` : ""}</Typography>
            </Paper>
          ))}
        </Stack>
      </Paper>
    </Box>
  );
}
