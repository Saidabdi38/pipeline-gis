from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('pipelines', '0009_point_main_line'),
    ]

    operations = [
        migrations.AddField(
            model_name='mapstyleconfig',
            name='borehole_marker_color',
            field=models.CharField(default='#0f766e', max_length=20),
        ),
        migrations.AddField(
            model_name='mapstyleconfig',
            name='borehole_marker_radius',
            field=models.PositiveIntegerField(default=7),
        ),
        migrations.AddField(
            model_name='mapstyleconfig',
            name='point_marker_color',
            field=models.CharField(default='#7c3aed', max_length=20),
        ),
        migrations.AddField(
            model_name='mapstyleconfig',
            name='point_marker_radius',
            field=models.PositiveIntegerField(default=6),
        ),
    ]
