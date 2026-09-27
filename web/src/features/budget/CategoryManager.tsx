import { zodResolver } from "@hookform/resolvers/zod";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, MenuItem, Paper, Stack, TextField, Typography } from "@mui/material";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { APIError, createCategory, deleteCategory, getCategoryDeletionPreview } from "../../api/client";
import type { Category, CategoryDeletionPreview, RecordType } from "../../api/client";
import { flattenCategories } from "./helpers";

const schema = z.object({
  name: z.string().trim().min(1, "Enter a category name.").max(128),
  parent_id: z.number().positive().nullable(),
});
type FormValues = z.infer<typeof schema>;
type SelectedCategory = { category: Category; preview: CategoryDeletionPreview; recordType: RecordType };

export function CategoryManager({ categories, recordType }: { categories: Category[]; recordType: RecordType }) {
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<SelectedCategory | null>(null);
  const activeRecordType = useRef(recordType);
  activeRecordType.current = recordType;
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { name: "", parent_id: null } });
  const { resetField } = form;
  useEffect(() => { resetField("parent_id"); setSelected(null); }, [recordType, resetField]);
  const create = useMutation({
    mutationFn: (values: FormValues) => createCategory({ ...values, record_type: recordType }),
    onSuccess: () => {
      form.reset({ name: "", parent_id: form.getValues("parent_id") });
      void queryClient.invalidateQueries({ queryKey: ["categories", recordType] });
    },
  });
  const inspect = useMutation({
    mutationFn: ({ category }: { category: Category; recordType: RecordType }) => getCategoryDeletionPreview(category.id),
    onSuccess: (preview, { category, recordType: requestedType }) => {
      if (requestedType === activeRecordType.current) setSelected({ category, preview, recordType: requestedType });
    },
  });
  const remove = useMutation({
    mutationFn: ({ category, preview }: SelectedCategory) => deleteCategory(category.id, preview),
    onSuccess: () => {
      setSelected(null);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["categories"] }),
        queryClient.invalidateQueries({ queryKey: ["records"] }),
        queryClient.invalidateQueries({ queryKey: ["breakdown"] }),
        queryClient.invalidateQueries({ queryKey: ["series"] }),
      ]);
    },
    onError: (error, { category, recordType: requestedType }) => {
      if (error instanceof APIError && error.status === 409 && requestedType === activeRecordType.current) {
        setSelected(null);
        inspect.mutate({ category, recordType: requestedType });
      }
    },
  });
  const options = flattenCategories(categories);
  const subcategoryCount = Math.max(0, (selected?.preview.category_count ?? 1) - 1);
  const recordCount = selected?.preview.record_count ?? 0;

  return (
    <Stack spacing={3}>
      <Paper component="form" sx={{ p: 3 }} onSubmit={form.handleSubmit((values) => create.mutate(values))} noValidate>
        <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) minmax(260px, 1.35fr) auto" }, alignItems: "start", gap: 2 }}>
          <Controller name="name" control={form.control} render={({ field }) => (
            <TextField fullWidth label="New category" name={field.name} inputRef={field.ref} value={field.value ?? ""} onChange={field.onChange} onBlur={field.onBlur} error={Boolean(form.formState.errors.name)} helperText={form.formState.errors.name?.message} />
          )} />
          <Controller name="parent_id" control={form.control} render={({ field }) => (
            <TextField fullWidth select label="Parent category (optional)" value={options.some(({ category }) => category.id === field.value) ? field.value : ""} name={field.name} inputRef={field.ref} onBlur={field.onBlur} onChange={(event) => field.onChange(event.target.value === "" ? null : Number(event.target.value))}>
              <MenuItem value="">None</MenuItem>
              {options.map(({ category, depth }) => <MenuItem key={category.id} value={category.id}>{"— ".repeat(depth)}{category.name}</MenuItem>)}
            </TextField>
          )} />
          <Button type="submit" variant="outlined" disabled={create.isPending} sx={{ minHeight: 56, px: 3, whiteSpace: "nowrap", width: { xs: "100%", md: "auto" } }}>Add category</Button>
        </Box>
        {create.error && <Typography role="alert" color="error" mt={2}>{create.error.message}</Typography>}
      </Paper>
      <Paper sx={{ p: 3 }}>
        <Typography variant="h6">Category tree</Typography>
        {inspect.error && <Typography role="alert" color="error" mt={2}>{inspect.error.message}</Typography>}
        {options.length === 0 && <Typography color="text.secondary" mt={1}>No categories yet.</Typography>}
        {options.map(({ category, depth }) => (
          <Stack key={category.id} direction="row" justifyContent="space-between" alignItems="center" mt={1} pl={depth * 2}>
            <Typography>{category.name}</Typography>
            <Button size="small" color="error" onClick={() => { remove.reset(); inspect.mutate({ category, recordType }); }} disabled={inspect.isPending || remove.isPending}>Delete</Button>
          </Stack>
        ))}
      </Paper>
      <Dialog open={selected !== null} onClose={() => { if (!remove.isPending) setSelected(null); }} aria-labelledby="delete-category-title" maxWidth="sm" fullWidth>
        <DialogTitle id="delete-category-title">Delete {selected?.category.name}?</DialogTitle>
        <DialogContent>
          <DialogContentText>
            This will permanently delete {recordCount} {recordCount === 1 ? "record" : "records"} and {subcategoryCount} {subcategoryCount === 1 ? "subcategory" : "subcategories"}, along with the selected category. Do you want to continue?
          </DialogContentText>
          {remove.error && <Alert severity="error" sx={{ mt: 2 }}>{remove.error.message}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setSelected(null); remove.reset(); }} disabled={remove.isPending}>Cancel</Button>
          <Button color="error" variant="contained" onClick={() => { if (selected) remove.mutate(selected); }} disabled={!selected || remove.isPending || inspect.isPending}>Delete category and records</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
