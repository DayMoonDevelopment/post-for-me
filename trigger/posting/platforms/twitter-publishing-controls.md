# X publishing controls

These options work with the integration's existing OAuth 1.0a user login or
OAuth 2.0 user login. No new scopes, consent, or lookup endpoints are needed.

| Configuration                        | Outgoing `POST /2/tweets` field | Restrictions                                                                                                                                                                             |
| ------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `geo: { place_id }`                  | `geo.place_id`                  | Supply an existing place ID. The posting account must enable geo in its X settings. X may omit the location otherwise. We do not look up places.                                         |
| `exclude_reply_user_ids: string[]`   | `reply.exclude_reply_user_ids`  | Requires the existing `reply_to_tweet_id`, which still maps to `reply.in_reply_to_tweet_id`. An empty list excludes nobody. X's reply eligibility restrictions still apply.              |
| `tagged_user_ids: string[]`          | `media.tagged_user_ids`         | At most 10 numeric user IDs, with 1–4 photos. Not supported with videos, GIFs, polls or quotes. Users must allow photo tagging; X can suppress tags according to their privacy settings. |
| `edit_options: { previous_post_id }` | `edit_options.previous_post_id` | The authenticated user must have X Premium and own the recent, edit-eligible post. X validates the original post's eligibility and edit limits.                                          |

`media` remains the existing array of files, not an X request object. Photo tags
are added to the publishing request after uploads complete, not to the upload
request. Uploads and alt text continue to use the appropriate endpoints for the
account's login type.

Account overrides are a **shallow merge**: an account-level `geo` or `edit_options`
replaces the entire corresponding platform-level object. Arrays also replace
the whole array; use an empty array to clear inherited tags or exclusions. Omit
an option to keep existing behavior. Explicit `false` disclosure values are
preserved. Numeric zero is not accepted in place of a string ID.

## Editing

Pass the latest post version's ID as `previous_post_id`. A successful edit returns
a new version ID and URL through the normal publishing result. No edit failure
is retried as a plain create request.

Polls and community posts are rejected locally when combined with edit options.
X also excludes promoted posts, replies to other accounts, reposts (not quotes),
collaborative posts and scheduled posts. Original-post restrictions cannot be
determined from this publishing configuration alone, so X's errors are returned
as publishing failures, without removing `edit_options`.

X's edit guide currently states 30 minutes and up to five edits; its October 3,
2025 changelog states one hour. We do not hard-code either window. X's
`edit_controls` (`is_edit_eligible`, `editable_until`, `edits_remaining`) and the
publishing endpoint determine actual eligibility.

## Official references (checked December 5, 2026)

- [Create or edit post](https://docs.x.com/x-api/posts/create-post)
- [OpenAPI](https://docs.x.com/openapi.json), `POST /2/tweets` request schemas and security
- [Integration guide](https://docs.x.com/x-api/posts/manage-tweets/integrate), profile settings
- [Edit posts](https://docs.x.com/x-api/fundamentals/edit-posts)
- [Changelog](https://docs.x.com/changelog)
