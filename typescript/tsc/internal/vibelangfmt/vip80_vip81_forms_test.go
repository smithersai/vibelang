package vibelangfmt

import "testing"

// VIP-80 and VIP-81: the formatter accepts `schema database`, checked sql
// templates, `@repr("C") schema`, `foreign` blocks and FFI imports. It lays
// out the TypeScript around them, leaves each form's own text and every SQL
// template untouched, and reaches a fixed point.
func TestFormatSqlAndFfiForms(t *testing.T) {
	formatter := dprintFormatter(t)
	cases := []struct{ name, source, want string }{
		{
			name: "schema database",
			source: `export schema database AppDb (dialect: "sqlite", naming: "snake_case") {
  table notes: Note {
    primary key (id)
    foreign key (authorId) references users(id)
  }
  table users: User { primary key (id) }
}
export   const   after  =  1
`,
			want: `export schema database AppDb (dialect: "sqlite", naming: "snake_case") {
  table notes: Note {
    primary key (id)
    foreign key (authorId) references users(id)
  }
  table users: User { primary key (id) }
}
export const after = 1
`,
		},
		{
			name: "sql templates",
			source: "export effect function find(id: NoteId, ids: ReadonlyArray<NoteId>) {\n" +
				"      const one = try AppDb.sql.one`SELECT * FROM notes WHERE id = ${id}`\n" +
				"  const many = try AppDb.sql`\n    SELECT n.id,   u.name AS authorName\n    FROM notes n LEFT JOIN users u ON u.id = n.author_id\n    WHERE n.id IN ${AppDb.sql.in( ids )}\n  `\n" +
				"  return {one,many}\n}\n",
			want: "export effect function find(id: NoteId, ids: ReadonlyArray<NoteId>) {\n" +
				"  const one = try AppDb.sql.one`SELECT * FROM notes WHERE id = ${id}`\n" +
				"  const many = try AppDb.sql`\n    SELECT n.id,   u.name AS authorName\n    FROM notes n LEFT JOIN users u ON u.id = n.author_id\n    WHERE n.id IN ${AppDb.sql.in(ids)}\n  `\n" +
				"  return { one, many }\n}\n",
		},
		{
			name: "repr C schema",
			source: `@repr("C")
export schema ImageHeader {
  readonly width: u32
  readonly height: u32
  readonly channels: u8
}
export   const   size  =  ImageHeader.size
`,
			want: `@repr("C")
export schema ImageHeader {
  readonly width: u32
  readonly height: u32
  readonly channels: u8
}
export const size = ImageHeader.size
`,
		},
		{
			name: "foreign",
			source: `export foreign "c" from "libimage" {
  pure fn image_pixel_count(hdr: ptr<ImageHeader>): u64
  effect fn image_decode(input: slice<u8>, out_hdr: mut ptr<ImageHeader>, out_pixels: mut slice<u8>): void ! ImageDecodeError
}
export effect function count(hdr: Uint8Array) {   return image_pixel_count( hdr ) }
`,
			want: `export foreign "c" from "libimage" {
  pure fn image_pixel_count(hdr: ptr<ImageHeader>): u64
  effect fn image_decode(input: slice<u8>, out_hdr: mut ptr<ImageHeader>, out_pixels: mut slice<u8>): void ! ImageDecodeError
}
export effect function count(hdr: Uint8Array) {
  return image_pixel_count(hdr)
}
`,
		},
		{
			name: "ffi import",
			source: `import {add_i32} from "./math.c" with {type: "ffi"}
export const sum = add_i32( 1, 2 )
`,
			want: `import { add_i32 } from "./math.c" with { type: "ffi" }
export const sum = add_i32(1, 2)
`,
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			once, err := Format(c.name+".vibe", c.source, formatter)
			if err != nil {
				t.Fatal(err)
			}
			if once != c.want {
				t.Fatalf("formatted:\n%s\nwant:\n%s", once, c.want)
			}
			twice, err := Format(c.name+".vibe", once, formatter)
			if err != nil {
				t.Fatal(err)
			}
			if once != twice {
				t.Fatalf("not idempotent:\n%s\nthen:\n%s", once, twice)
			}
		})
	}
}
