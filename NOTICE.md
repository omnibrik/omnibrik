# Copyright and license

Omnibrik CRM
Copyright (C) 2026 the Omnibrik CRM authors

This software is licensed under the Elastic License 2.0, and you may use it only as that license allows. The full text is in the file [LICENSE](LICENSE).

The licensor is the owner of the Omnibrik CRM project: the person or company in control of the GitHub organization [omnibrik](https://github.com/omnibrik).

## Additional permissions

The licensor adds the permissions below to the Elastic License 2.0. They only widen your rights. "The Software" means Omnibrik CRM, changed or unchanged.

### 1. Working with your own customers and partners

You may let your employees, contractors, customers, suppliers and other people your company does business with use the Software that your company runs, including the client cabinet, forms, chats and the API. This is not a hosted or managed service as long as they use it to do business with your company and you do not offer them the Software itself as a service.

### 2. Installing the Software for others

You may install, set up, change, update and support the Software for another company, for a fee or for free, on a server that this company owns or rents in its own name. That company then uses the Software under the same license and permissions.

### 3. Modules and other programs

"The Interfaces" means the documented ways in which other software communicates with the Software:

1. the `crm` object that the Software makes available to the code of a module, together with the module file format;
2. the HTTP API whose addresses begin with `/api/v1`, and its OpenAPI description;
3. webhooks sent by the Software;
4. the Model Context Protocol server at the address `/mcp`, and connections that the Software makes to MCP servers of others.

You may distribute a module or another work that communicates with the Software only through the Interfaces under terms of your choice. Installing such a module in the Software, running it there or distributing it together with a copy of the Software does not by itself bring that module under the license of the Software.

You may also copy the examples from the folder `examples/modules`, the files that the command `npm run module` creates, and the code samples from the folder `docs` into your own works under terms of your choice.

This permission does not extend to modifications of the Software itself or to copies of other parts of its source code.

## Hosting the Software for others

Running the Software yourself and giving other companies or people access to it over a network as a service, for a fee or for free, needs a written agreement with the licensor. To ask for one, open the form [Partnership](https://github.com/omnibrik/omnibrik-crm/issues/new?template=partner.yml).

## Third-party components

| Component | License | Where |
|---|---|---|
| Onest typeface | SIL Open Font License 1.1 | `server/fonts`, text in `server/fonts/LICENSE` |
| Messenger logos in the inbox | Drawings from Simple Icons, CC0 1.0; the marks belong to the services | `web/src/ui/Brand.tsx` |
| Libraries from the npm registry | Free licenses only, listed in `package-lock.json` | `node_modules` after installation |

Their own licenses apply to them. Names and logos of other companies mentioned in the interface and documentation belong to their owners.

---

По-русски, для удобства. Юридическую силу имеет английский текст выше.

Omnibrik CRM распространяется по лицензии Elastic License 2.0. Права на программу даёт владелец проекта, то есть тот, кто управляет организацией [omnibrik](https://github.com/omnibrik) на GitHub. К лицензии он добавил три разрешения:

1. Пускать в CRM своей компании сотрудников, подрядчиков, клиентов и поставщиков можно, если они работают в ней с вашей компанией, а сама CRM им не продаётся.
2. Ставить, настраивать и сопровождать CRM другой компании, в том числе за деньги, можно на сервере, который принадлежит этой компании или арендован на её имя.
3. Модуль или программа, которые общаются с CRM только через объект `crm`, API `/api/v1`, веб-хуки и MCP, могут иметь любую лицензию. Примеры из `examples/modules`, заготовки `npm run module` и код из `docs` можно брать в свои работы на любых условиях.

Держать CRM у себя и давать другим компаниям или людям работать в ней по сети, за деньги или бесплатно, можно только по письменному договору с владельцем проекта.
