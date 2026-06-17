# Generated manually for Point main line support

from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0008_point_pointgps'),
    ]

    operations = [
        migrations.AddField(
            model_name='point',
            name='main_line',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='points', to='pipelines.mainline'),
        ),
    ]
