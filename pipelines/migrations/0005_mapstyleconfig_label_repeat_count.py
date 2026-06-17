# Generated manually for map label repetition setting

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0004_pipeline_label_offsets'),
    ]

    operations = [
        migrations.AddField(
            model_name='mapstyleconfig',
            name='label_repeat_count',
            field=models.PositiveIntegerField(default=1, help_text='How many times each pipeline name should appear on the map'),
        ),
    ]
