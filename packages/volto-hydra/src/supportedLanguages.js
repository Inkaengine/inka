/**
 * The interface languages this admin offers the editor.
 *
 * Volto's default is every language it knows a name for — sixteen of them —
 * and the message catalogue for each is loaded separately, by a dynamic import
 * in server.jsx whose failure lands in an empty `catch`. A language with no
 * catalogue is therefore still negotiated, still becomes `intl.locale`, and
 * still renders in English out of each message's own `defaultMessage`. Nothing
 * looks wrong; only `Intl`-formatted dates move. So the admin cannot be
 * allowed to offer a language it has no words for — it would not fail, it
 * would lie quietly (Inka #957).
 *
 * This admin ships one catalogue, so it offers one language. Supporting more
 * is the deployer's decision, not ours to make on their behalf: they add the
 * catalogues (`pnpm i18n` compiles the `.po` sources under `locales/`) and
 * widen this setting from their own addon.
 */
const supportedLanguages = ['en'];

export default supportedLanguages;
