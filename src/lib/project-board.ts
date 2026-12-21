/**
 * The Project board (public project postings) is hidden for now. "Post a job"
 * is the one way for a homeowner to ask for a tradesperson, with one review
 * queue for staff.
 *
 * Hidden means: no menu link, no admin home link, not in the sitemap, and
 * its pages ask search engines not to list them. The pages, the data and the
 * review queue are all still in place, so setting this back to true brings
 * the board back.
 */
export const PROJECT_BOARD_VISIBLE: boolean = false;
