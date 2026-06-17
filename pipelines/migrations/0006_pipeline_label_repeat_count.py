# Generated manually for line-specific map label repetition

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0005_mapstyleconfig_label_repeat_count'),
    ]

    operations = [
        migrations.AddField(
            model_name='pipeline',
            name='label_repeat_count',
            field=models.PositiveIntegerField(default=0, help_text='Line-specific label repeat count. 0 uses the global map setting.'),
        ),
    ]
