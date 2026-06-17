from django.db import migrations, models


def set_default_label_text_color_black(apps, schema_editor):
    MapStyleConfig = apps.get_model('pipelines', 'MapStyleConfig')
    Pipeline = apps.get_model('pipelines', 'Pipeline')
    MapStyleConfig.objects.filter(label_text_color__iexact='#0f766e').update(label_text_color='#000000')
    Pipeline.objects.filter(map_label_text_color__iexact='#0f766e').update(map_label_text_color='')


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0012_borehole_point_specific_marker_style'),
    ]

    operations = [
        migrations.AlterField(
            model_name='mapstyleconfig',
            name='label_text_color',
            field=models.CharField(default='#000000', max_length=20),
        ),
        migrations.RunPython(set_default_label_text_color_black, migrations.RunPython.noop),
    ]
