package portability

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/xuri/excelize/v2"
	"reflect"
	"strings"
	"testing"
)

func example() Record {
	return Record{Source: "installation-1", SourceAccount: "9007199254740993", SourceID: "9007199254740995", RecordType: "expense", CategoryPath: []string{"Еда/напитки", "Groceries, weekly"}, Amount: "12.345", Currency: "KWD", OccurredOn: "2020-02-29", Description: "\t=HYPERLINK(\"https://example.test\")\nПродукты", Conversion: json.RawMessage(`{"rate":"1.123456789012345678","requested_date":"2019-12-31","effective_date":"2019-12-30","source":"manual","converted_amount":"13.87"}`)}
}
func TestPortableRoundTrips(t *testing.T) {
	for _, format := range []Format{CSV, TSV, XLSX} {
		t.Run(string(format), func(t *testing.T) {
			want := []Record{example(), example()}
			want[1].Description = "'literal apostrophe, quotes \" and\t tabs"
			want[1].SourceID = "other"
			var buf bytes.Buffer
			if err := Write(context.Background(), format, &buf, want); err != nil {
				t.Fatal(err)
			}
			table, err := Read(context.Background(), format, bytes.NewReader(buf.Bytes()), Options{})
			if err != nil {
				t.Fatal(err)
			}
			if table.Rows[0].Number != 2 {
				t.Fatalf("physical row=%d", table.Rows[0].Number)
			}
			got, err := DecodePortable(table)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("round trip differs:\n%+v\n%+v", got, want)
			}
			if format == XLSX {
				f, err := excelize.OpenReader(bytes.NewReader(buf.Bytes()))
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				for _, cell := range []string{"E2", "H2", "K2", "L2"} {
					formula, err := f.GetCellFormula("Sheet1", cell)
					if err != nil || formula != "" {
						t.Fatalf("formula at %s: %s %v", cell, formula, err)
					}
					typ, err := f.GetCellType("Sheet1", cell)
					if err != nil || typ != excelize.CellTypeSharedString {
						t.Fatalf("exact field %s not text: %v %v", cell, typ, err)
					}
				}
			}
		})
	}
}
func TestSafeDelimitedText(t *testing.T) {
	for _, description := range []string{"=1+2", " +123", "-123", "@SUM(A1)", "\r=CMD()", "'already quoted", "ordinary", "\x00+123", "\ufeff=1+1", "original\\r text", "line1\r\nline2"} {
		r := example()
		r.Description = description
		var buf bytes.Buffer
		if err := Write(context.Background(), CSV, &buf, []Record{r}); err != nil {
			t.Fatal(err)
		}
		table, err := Read(context.Background(), CSV, &buf, Options{})
		if err != nil {
			t.Fatal(err)
		}
		if dangerous(table.Rows[0].Values[10]) {
			t.Fatal("unsafe cell")
		}
		got, err := DecodePortable(table)
		if err != nil || got[0].Description != description {
			t.Fatalf("loss: %q %+v %v", description, got, err)
		}
	}
}
func TestDelimitedMappingInput(t *testing.T) {
	table, err := Read(context.Background(), CSV, strings.NewReader("\ufeffdate;amount;name\r\n2020-01-01;\"1,25\";\"a;b\"\r\n\r\n2020-01-02;2;ok"), Options{Delimiter: ';'})
	if err != nil {
		t.Fatal(err)
	}
	if len(table.Rows) != 2 || table.Rows[1].Number != 4 || table.Rows[0].Values[1] != "1,25" {
		t.Fatalf("%+v", table)
	}
}
func TestReadLimitsAndErrors(t *testing.T) {
	for _, tc := range []struct {
		name   string
		format Format
		data   string
		opts   Options
		want   error
	}{
		{"bytes", CSV, "a\n1234", Options{Limits: Limits{MaxBytes: 3}}, ErrSize},
		{"rows", CSV, "a\n1\n2", Options{Limits: Limits{MaxRows: 1}}, ErrRows},
		{"columns", TSV, "a\tb\n1\t2", Options{Limits: Limits{MaxColumns: 1}}, ErrStructure},
		{"unknown", "xls", "data", Options{}, nil}, {"empty", CSV, "", Options{}, nil}, {"bad quote", CSV, "a\n\"bad", Options{}, nil}, {"bad utf8", CSV, "a\n\xff", Options{}, nil}, {"bad workbook", XLSX, "bad", Options{}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Read(context.Background(), tc.format, strings.NewReader(tc.data), tc.opts)
			if err == nil {
				t.Fatal("expected rejection")
			}
			if tc.want != nil && !errors.Is(err, tc.want) {
				t.Fatalf("%v", err)
			}
		})
	}
}
func workbook(t *testing.T, fn func(*excelize.File)) []byte {
	t.Helper()
	f := excelize.NewFile()
	defer f.Close()
	fn(f)
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
func TestWorkbookSheetChoiceAndFormula(t *testing.T) {
	data := workbook(t, func(f *excelize.File) {
		f.SetCellStr("Sheet1", "A1", "Header")
		f.SetCellStr("Sheet1", "A2", "Original")
		f.NewSheet("Second")
		f.SetCellStr("Second", "A1", "Header")
		f.SetCellStr("Second", "A2", "Chosen")
	})
	table, err := Read(context.Background(), XLSX, bytes.NewReader(data), Options{})
	if err == nil || len(table.Sheets) != 2 {
		t.Fatal("ambiguous worksheet silently selected")
	}
	table, err = Read(context.Background(), XLSX, bytes.NewReader(data), Options{Sheet: "Second"})
	if err != nil || table.Rows[0].Values[0] != "Chosen" {
		t.Fatalf("%+v %v", table, err)
	}
	if _, err = Read(context.Background(), XLSX, bytes.NewReader(data), Options{Sheet: "missing"}); err == nil {
		t.Fatal("missing sheet accepted")
	}
	data = workbook(t, func(f *excelize.File) {
		f.SetCellStr("Sheet1", "A1", "Header")
		f.SetCellFormula("Sheet1", "A2", "1+1")
	})
	if _, err = Read(context.Background(), XLSX, bytes.NewReader(data), Options{}); err == nil {
		t.Fatal("formula accepted")
	}
}
func TestWorkbookResourceBounds(t *testing.T) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	w, _ := z.Create("xl/worksheets/sheet1.xml")
	w.Write([]byte(strings.Repeat("x", 4096)))
	z.Close()
	if _, err := Read(context.Background(), XLSX, &buf, Options{Limits: Limits{MaxUnzipBytes: 100}}); !errors.Is(err, ErrSize) {
		t.Fatalf("unzip bound: %v", err)
	}
	buf.Reset()
	z = zip.NewWriter(&buf)
	w, _ = z.Create("../escape")
	w.Write([]byte("x"))
	z.Close()
	if _, err := Read(context.Background(), XLSX, &buf, Options{}); !errors.Is(err, ErrStructure) {
		t.Fatalf("unsafe path: %v", err)
	}
	data := workbook(t, func(f *excelize.File) {
		f.SetCellStr("Sheet1", "A1", "header")
		f.SetCellStr("Sheet1", "A30", "sparse")
	})
	if _, err := Read(context.Background(), XLSX, bytes.NewReader(data), Options{Limits: Limits{MaxRows: 1}}); !errors.Is(err, ErrStructure) {
		t.Fatalf("sparse bound: %v", err)
	}
}
func TestDefaultTenThousandRowLimit(t *testing.T) {
	for _, format := range []Format{CSV, TSV, XLSX} {
		t.Run(string(format), func(t *testing.T) {
			records := make([]Record, 10000)
			for i := range records {
				records[i] = example()
			}
			var buf bytes.Buffer
			if err := Write(context.Background(), format, &buf, records); err != nil {
				t.Fatal(err)
			}
			table, err := Read(context.Background(), format, bytes.NewReader(buf.Bytes()), Options{})
			if err != nil || len(table.Rows) != 10000 {
				t.Fatalf("exact limit: %d %v", len(table.Rows), err)
			}
			records = append(records, example())
			buf.Reset()
			if err = Write(context.Background(), format, &buf, records); err != nil {
				t.Fatal(err)
			}
			if _, err = Read(context.Background(), format, &buf, Options{}); !errors.Is(err, ErrRows) {
				t.Fatalf("excess row accepted: %v", err)
			}
		})
	}
}
func TestCancellationAndMalformedPortable(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Read(ctx, CSV, strings.NewReader("a\n1"), Options{}); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := Write(ctx, CSV, &bytes.Buffer{}, nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	for _, table := range []Table{{Columns: []string{"schema_version"}}, {Columns: append(append([]string{}, Headers...), "source_id")}, {Columns: Headers, Rows: []Row{{Number: 2, Values: []string{"future"}}}}} {
		if _, err := DecodePortable(table); err == nil {
			t.Fatal("bad schema accepted")
		}
	}
	r := example()
	r.Conversion = json.RawMessage(`bad`)
	if err := Write(context.Background(), CSV, &bytes.Buffer{}, []Record{r}); err == nil {
		t.Fatal("invalid conversion exported")
	}
	if err := Write(context.Background(), "xls", &bytes.Buffer{}, nil); err == nil {
		t.Fatal("legacy XLS exported")
	}
	r = example()
	r.Description = strings.Repeat("x", 32768)
	if err := Write(context.Background(), XLSX, &bytes.Buffer{}, []Record{r}); err == nil {
		t.Fatal("truncated cell exported")
	}
}

func TestDefaultByteBoundary(t *testing.T) {
	const limit = 10 << 20
	data := "header\n" + strings.Repeat("x", limit-len("header\n"))
	table, err := Read(context.Background(), CSV, strings.NewReader(data), Options{})
	if err != nil || len(table.Rows) != 1 {
		t.Fatalf("10 MiB boundary: %v", err)
	}
	if _, err = Read(context.Background(), CSV, strings.NewReader(data+"x"), Options{}); !errors.Is(err, ErrSize) {
		t.Fatalf("10 MiB+1 accepted: %v", err)
	}
}

func TestPortableWithoutConversion(t *testing.T) {
	r := example()
	r.Conversion = nil
	var buf bytes.Buffer
	if err := Write(context.Background(), CSV, &buf, []Record{r}); err != nil {
		t.Fatal(err)
	}
	table, err := Read(context.Background(), CSV, &buf, Options{})
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodePortable(table)
	if err != nil || !reflect.DeepEqual(got, []Record{r}) {
		t.Fatalf("%+v %v", got, err)
	}
	if _, err = json.Marshal(got); err != nil {
		t.Fatal(err)
	}
}
