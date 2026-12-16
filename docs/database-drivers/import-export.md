# Import and export

| What | Where | Formats |
| --- | --- | --- |
| Export a table | ⤓ on the table in Atlas | CSV, JSON, SQL (chosen by the file name) |
| Export a query result | **Export** on the result card | CSV, JSON, SQL |
| Import into a table | ⤒ on the table in Atlas | CSV, TSV, JSON, newline-delimited JSON |
| Run a SQL file | **Run file…** in Atlas, or the command palette | `.sql` |

Each transfer is a card with progress and **Cancel**. It runs on its own database session, so the
connection stays usable, and it is streamed: files of any size are processed in bounded memory.
At most four run at once. Transfers go through the SSH tunnel when the connection uses one.

## Export

- Exporting a query runs it again and writes every row, not just the rows shown.
- Only statements that read can be exported; they run in a read-only transaction.
- The file is written beside the target as `.devnex-part` and renamed when complete, so a failed or
  cancelled export leaves nothing behind and an existing file untouched.
- Export stops when less than 200 MB of disk space remains.
- SQL output holds `INSERT` statements only, not the table definition.
- In CSV an empty field is `NULL` and `""` is an empty string. Binary values are written as `0x…`.
- Numbers that JavaScript cannot hold exactly are written as text.

## Import

- CSV needs a header row. Comma, semicolon and tab are detected from it.
- Columns are matched to the table by name; columns left out get their defaults.
- **All or nothing** runs in one transaction. **Keep good rows** commits as it goes and lists the first
  20 rows that failed.
- `0x…` text becomes bytes only for binary columns.

## SQL files

Statements are split with regard to quotes, comments, PostgreSQL dollar quoting and MySQL
`DELIMITER`, and run one at a time. Cancelling does not undo statements that already ran.

PostgreSQL `COPY … FROM STDIN` and psql commands are not supported: create dumps with
`pg_dump --inserts`.

## Not yet

Table definitions, XML, BSON, native backup formats, pause and resume, and a choice of batch size,
delimiter or text encoding (files are read and written as UTF-8).
