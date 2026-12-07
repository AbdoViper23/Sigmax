/** Document titles: "<page> – Sigmax", or the product line on the landing page. */
export const SITE_TITLE = "Sigmax: confidential copy trading on Stellar";

export const pageTitle = (page?: string) => (page ? `${page} – Sigmax` : SITE_TITLE);

/** `head` option for a route with a fixed title. */
export const titled = (page?: string) => () => ({ meta: [{ title: pageTitle(page) }] });
