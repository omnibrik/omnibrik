# Documents

An invoice, a certificate of completion, a contract or a label from a template, in PDF and Word. The **Documents** section is open to those who build processes.

## Make a template

1. Create a template from a ready example, from scratch or from your own Word file.
2. Choose where the data comes from: a table record or a request.
3. Add blocks: a heading, text, a table, the parties’ details, a logo, a QR code, a barcode, a signature. The real PDF is on the right.

In your own Word file the data is marked with tags: `{{Client}}`, `{{Amount}}`. Table rows are repeated by a pair of tags, `{{#Items}}` and `{{/Items}}`. The list of tags for your table is shown next to it. If there is a typo in a tag, the system names it and suggests a similar one.

A PDF from a Word file is possible only if LibreOffice is installed on the server.

## Issue a document

- The **Document** button in a record card or in a request.
- The **Create document** step in a process: the file goes into a field of the request and the record.

Numbers go in order, each template has its own counter. A rebuilt document keeps its number and becomes a new version, the earlier file stays.

## Client consent

You can send the client a link: they open the document, get a code and answer whether they agree. The mark with the date is printed on a separate page.

No answer by the due date? The process moves on with the value **client replied** set to “no”, so silence isn’t taken for a refusal: add a condition and call.

> This is a simple confirmation by code, not a qualified electronic signature. Where the law requires one, use an e-signature service.
