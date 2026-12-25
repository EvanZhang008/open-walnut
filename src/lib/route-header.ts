/**
 * The answer header that names the route which gave a JSON answer, as its template
 * (`/api/v1/tasks/:id`): set by web/middleware/work-memory-routes.ts, read by the page for its
 * over-budget lines (web/src/utils/frame-work.ts). Never the URL, nor a parameter's value.
 */
export const ROUTE_HEADER = 'x-walnut-route'
