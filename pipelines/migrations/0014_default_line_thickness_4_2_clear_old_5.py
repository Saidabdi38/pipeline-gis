from django.db import migrations, models


def set_default_thickness(apps, schema_editor):
    MapStyleConfig = apps.get_model("pipelines", "MapStyleConfig")
    Pipeline = apps.get_model("pipelines", "Pipeline")

    # Global main-line default should be 4.
    MapStyleConfig.objects.filter(line_weight=5).update(line_weight=4)

    # Existing line-specific 5 values were the old default and prevented blank/default behavior.
    # Clear them so the renderer can use Main Line = 4 and Subline = 2 defaults.
    Pipeline.objects.filter(map_line_weight=5).update(map_line_weight=None)


class Migration(migrations.Migration):

    dependencies = [
        ("pipelines", "0013_default_label_text_color_black"),
    ]

    operations = [
        migrations.AlterField(
            model_name="mapstyleconfig",
            name="line_weight",
            field=models.PositiveIntegerField(default=4, help_text="Default main-line thickness. Sublines use 2 when no specific thickness is saved."),
        ),
        migrations.RunPython(set_default_thickness, migrations.RunPython.noop),
    ]
