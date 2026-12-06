defmodule AadOS.Api.Repo.Migrations.AddBodyOnlyMailSearch do
  use Ecto.Migration

  # Keep body-only search distinct from the existing generic index, whose text also contains
  # subject, sender and recipients. Null marks old rows for background re-indexing by the web app.
  def change do
    alter table(:mail_bodies) do
      add :body_text, :text
    end

    execute(
      """
      ALTER TABLE mail_bodies ADD COLUMN body_search tsvector
      GENERATED ALWAYS AS (to_tsvector('simple', left(coalesce(body_text,''), 200000))) STORED
      """,
      "ALTER TABLE mail_bodies DROP COLUMN body_search"
    )

    execute("CREATE INDEX mail_bodies_body_search_idx ON mail_bodies USING GIN (body_search)", "DROP INDEX mail_bodies_body_search_idx")
  end
end
